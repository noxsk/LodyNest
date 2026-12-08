import { mutation, query } from './_generated/server';
import { v } from 'convex/values';
import { hashDeviceCredential, requireE2eeDeviceAccess } from './lib/e2eeAuth';
import { sha256Hex } from './lib/session';

const remoteMachineOfferV1Validator = v.object({
  version: v.literal(1),
  accountId: v.string(),
  workspaceId: v.string(),
  genesisHash: v.string(),
  genesisRecordHex: v.string(),
  membershipId: v.string(),
  frontendSigningPublicKey: v.string(),
  pairingSessionId: v.string(),
  deploymentUrl: v.string(),
  ingressUrl: v.string(),
  expiresAt: v.number(),
  token: v.string(),
  signature: v.string(),
});

const remoteMachineOfferV2Validator = v.object({
  version: v.literal(2),
  accountId: v.string(),
  workspaceId: v.string(),
  genesisHash: v.string(),
  membershipId: v.string(),
  approverDeviceId: v.string(),
  approverSigningPublicKey: v.string(),
  checkpointPosition: v.number(),
  checkpointHash: v.string(),
  pairingSessionId: v.string(),
  deploymentUrl: v.string(),
  ingressUrl: v.string(),
  expiresAt: v.number(),
  token: v.string(),
  signature: v.string(),
});

const remoteMachineOfferValidator = v.union(
  remoteMachineOfferV1Validator,
  remoteMachineOfferV2Validator
);

function toPairingStatus(row: {
  pairingSessionId: string;
  status:
    | 'pending'
    | 'claimed'
    | 'admitting'
    | 'admitted'
    | 'conflict'
    | 'cancelled'
    | 'expired'
    | 'ready';
  expiresAt: number;
  materialJson?: string;
  claimMac?: string;
  noAdmissionReserved: boolean;
  locationJson?: string;
}) {
  const effectiveStatus =
    row.status === 'pending' && Date.now() > row.expiresAt ? ('expired' as const) : row.status;
  return {
    pairingSessionId: row.pairingSessionId,
    status: effectiveStatus,
    expiresAt: row.expiresAt,
    material: row.materialJson ? JSON.parse(row.materialJson) : null,
    ...(row.claimMac ? { claimMac: row.claimMac } : {}),
    noAdmissionReserved: row.noAdmissionReserved,
    location: row.locationJson ? JSON.parse(row.locationJson) : null,
  };
}

// --- CloudApi `e2eeMachinePairing` namespace (7 public functions) ---

export const begin = mutation({
  args: {
    workspaceId: v.string(),
    credential: v.string(),
    cliToken: v.optional(v.string()),
    offer: remoteMachineOfferValidator,
  },
  handler: async (ctx, args) => {
    const device = await requireE2eeDeviceAccess(ctx, args);
    const existing = await ctx.db
      .query('e2eeMachinePairingSessions')
      .withIndex('by_workspace_session', (q) =>
        q
          .eq('workspaceId', args.workspaceId)
          .eq('pairingSessionId', args.offer.pairingSessionId)
      )
      .first();

    if (existing) {
      return toPairingStatus(existing);
    }

    const tokenHash = await sha256Hex(args.offer.token);
    const now = Date.now();
    const record = {
      workspaceId: args.workspaceId,
      pairingSessionId: args.offer.pairingSessionId,
      accountId: device.accountId,
      tokenHash,
      offerJson: JSON.stringify(args.offer),
      status: 'pending' as const,
      noAdmissionReserved: true,
      expiresAt: args.offer.expiresAt,
      createdAt: now,
      updatedAt: now,
    };
    await ctx.db.insert('e2eeMachinePairingSessions', record);
    return toPairingStatus(record);
  },
});

export const inspect = query({
  args: {
    workspaceId: v.string(),
    credential: v.string(),
    cliToken: v.optional(v.string()),
    pairingSessionId: v.string(),
  },
  handler: async (ctx, args) => {
    await requireE2eeDeviceAccess(ctx, args);
    const row = await ctx.db
      .query('e2eeMachinePairingSessions')
      .withIndex('by_workspace_session', (q) =>
        q.eq('workspaceId', args.workspaceId).eq('pairingSessionId', args.pairingSessionId)
      )
      .first();
    if (!row) {
      throw new Error('machine_pairing_not_found');
    }
    return toPairingStatus(row);
  },
});

export const cancel = mutation({
  args: {
    workspaceId: v.string(),
    credential: v.string(),
    cliToken: v.optional(v.string()),
    pairingSessionId: v.string(),
  },
  handler: async (ctx, args) => {
    await requireE2eeDeviceAccess(ctx, args);
    const row = await ctx.db
      .query('e2eeMachinePairingSessions')
      .withIndex('by_workspace_session', (q) =>
        q.eq('workspaceId', args.workspaceId).eq('pairingSessionId', args.pairingSessionId)
      )
      .first();
    if (!row) {
      throw new Error('machine_pairing_not_found');
    }
    if (row.status !== 'ready' && row.status !== 'admitted') {
      await ctx.db.patch(row._id, {
        status: 'cancelled',
        updatedAt: Date.now(),
      });
      return toPairingStatus({ ...row, status: 'cancelled' });
    }
    return toPairingStatus(row);
  },
});

export const authorizeExisting = mutation({
  args: {
    workspaceId: v.string(),
    credential: v.string(),
    cliToken: v.optional(v.string()),
    pairingSessionId: v.string(),
  },
  handler: async (ctx, args) => {
    const device = await requireE2eeDeviceAccess(ctx, args);
    const row = await ctx.db
      .query('e2eeMachinePairingSessions')
      .withIndex('by_workspace_session', (q) =>
        q.eq('workspaceId', args.workspaceId).eq('pairingSessionId', args.pairingSessionId)
      )
      .first();
    if (!row) {
      throw new Error('machine_pairing_not_found');
    }
    if (row.materialJson) {
      const material = JSON.parse(row.materialJson) as {
        machineId?: string;
        deviceId?: string;
        signingPublicKey?: string;
        credentialHash?: string;
      };
      if (material.credentialHash) {
        const existingCred = await ctx.db
          .query('e2eeDeviceCredentials')
          .withIndex('by_workspace_credHash', (q) =>
            q
              .eq('workspaceId', args.workspaceId)
              .eq('credentialHash', material.credentialHash!.toLowerCase())
          )
          .first();
        if (!existingCred) {
          await ctx.db.insert('e2eeDeviceCredentials', {
            workspaceId: args.workspaceId,
            accountId: device.accountId,
            credentialHash: material.credentialHash.toLowerCase(),
            signingPublicKey: material.deviceId ?? material.signingPublicKey,
            machineId: material.machineId,
            kind: 'machine',
            createdAt: Date.now(),
          });
        }
      }
    }

    await ctx.db.patch(row._id, {
      status: 'admitted',
      noAdmissionReserved: false,
      updatedAt: Date.now(),
    });
    return toPairingStatus({ ...row, status: 'admitted', noAdmissionReserved: false });
  },
});

export const bootstrap = query({
  args: {
    workspaceId: v.string(),
    credential: v.string(),
    machineId: v.string(),
  },
  handler: async (ctx, args) => {
    const credHash = await hashDeviceCredential(args.credential);
    const cred = await ctx.db
      .query('e2eeDeviceCredentials')
      .withIndex('by_workspace_credHash', (q) =>
        q.eq('workspaceId', args.workspaceId).eq('credentialHash', credHash)
      )
      .first();
    if (!cred || cred.revokedAt !== undefined) {
      return { status: 'unauthorized' as const, reason: 'invalid_credential' };
    }
    if (cred.machineId && cred.machineId !== args.machineId) {
      return { status: 'unauthorized' as const, reason: 'machine_id_mismatch' };
    }

    const ws = await ctx.db
      .query('e2eeWorkspaces')
      .withIndex('by_workspaceId', (q) => q.eq('workspaceId', args.workspaceId))
      .first();
    if (!ws || ws.contentMode !== 'e2ee' || !ws.genesisHash) {
      return { status: 'unauthorized' as const, reason: 'workspace_not_found' };
    }

    return {
      status: 'authorized' as const,
      userId: cred.accountId,
      workspaces: [
        {
          id: ws.workspaceId,
          name: ws.name ?? ws.workspaceId,
          slug: ws.slug ?? null,
          role: 'member',
          contentMode: 'e2ee' as const,
          genesisHash: ws.genesisHash,
        },
      ],
    };
  },
});

export const workspaceEntitlement = query({
  args: {
    workspaceId: v.string(),
    credential: v.string(),
    machineId: v.string(),
  },
  handler: async (ctx, args) => {
    const credHash = await hashDeviceCredential(args.credential);
    const cred = await ctx.db
      .query('e2eeDeviceCredentials')
      .withIndex('by_workspace_credHash', (q) =>
        q.eq('workspaceId', args.workspaceId).eq('credentialHash', credHash)
      )
      .first();
    if (!cred || cred.revokedAt !== undefined) {
      return { valid: false as const, reason: 'invalid_credential' };
    }
    return {
      valid: true as const,
      effectivePlanTier: 'enterprise' as const,
      checkoutPending: false,
    };
  },
});

export const complete = mutation({
  args: {
    workspaceId: v.string(),
    credential: v.string(),
    cliToken: v.optional(v.string()),
    pairingSessionId: v.string(),
    includeBootstrap: v.optional(v.literal(true)),
  },
  handler: async (ctx, args) => {
    const device = await requireE2eeDeviceAccess(ctx, args);
    const row = await ctx.db
      .query('e2eeMachinePairingSessions')
      .withIndex('by_workspace_session', (q) =>
        q.eq('workspaceId', args.workspaceId).eq('pairingSessionId', args.pairingSessionId)
      )
      .first();
    if (!row) {
      throw new Error('machine_pairing_not_found');
    }

    await ctx.db.patch(row._id, {
      status: 'ready',
      noAdmissionReserved: false,
      updatedAt: Date.now(),
    });

    const baseStatus = toPairingStatus({
      ...row,
      status: 'ready',
      noAdmissionReserved: false,
    });

    if (args.includeBootstrap) {
      const ws = await ctx.db
        .query('e2eeWorkspaces')
        .withIndex('by_workspaceId', (q) => q.eq('workspaceId', args.workspaceId))
        .first();
      const bootstrapReply =
        ws && ws.contentMode === 'e2ee' && ws.genesisHash
          ? {
              status: 'authorized' as const,
              userId: device.accountId,
              workspaces: [
                {
                  id: ws.workspaceId,
                  name: ws.name ?? ws.workspaceId,
                  slug: ws.slug ?? null,
                  role: 'member',
                  contentMode: 'e2ee' as const,
                  genesisHash: ws.genesisHash,
                },
              ],
            }
          : { status: 'unauthorized' as const, reason: 'workspace_not_found' };

      return { ...baseStatus, bootstrap: bootstrapReply };
    }

    return baseStatus;
  },
});
