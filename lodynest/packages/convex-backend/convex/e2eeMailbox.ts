import { mutation, query } from './_generated/server';
import { v } from 'convex/values';
import { requireE2eeDeviceAccess, sha256HexBytes } from './lib/e2eeAuth';

const MAX_ENVELOPES_PER_REVISION = 16;
const MAX_BATCH_STATUS_SLOTS = 100;

const slotValidator = v.object({
  genesis: v.string(),
  epoch: v.number(),
  recipient: v.string(),
});

function deriveSlotStatus(
  slot: { genesis: string; epoch: number; recipient: string },
  slotRow: {
    repairRevision: number;
    reportedRevision?: number;
    status?:
      | 'NeedsEnvelope'
      | 'EnvelopeStored'
      | 'InstallationReported'
      | 'Ineligible'
      | 'Obsolete';
  } | null,
  activeEnvelopeCount: number
) {
  const revision = slotRow?.repairRevision ?? 0;
  if (slotRow?.status === 'Ineligible' || slotRow?.status === 'Obsolete') {
    return { ...slot, revision, status: slotRow.status };
  }
  if (slotRow?.reportedRevision !== undefined && slotRow.reportedRevision >= revision) {
    return { ...slot, revision, status: 'InstallationReported' as const };
  }
  if (activeEnvelopeCount > 0) {
    return { ...slot, revision, status: 'EnvelopeStored' as const };
  }
  return { ...slot, revision, status: 'NeedsEnvelope' as const };
}

/**
 * Extracts unverified routing metadata from an epoch envelope delivery ID or frame.
 * Clients independently authenticate every envelope against their pinned ledger.
 */
function parseDeliveryRouting(id: string, fallbackGenesis: string): {
  genesis: string;
  epoch: number;
  recipient: string;
} {
  // Expected canonical delivery id formats like `<genesis>:<epoch>:<recipient>` or `<epoch>:<recipient>`
  const parts = id.split(':');
  if (parts.length >= 3 && /^[0-9a-f]{64}$/i.test(parts[0]!)) {
    return {
      genesis: parts[0]!.toLowerCase(),
      epoch: Number.parseInt(parts[1]!, 10) || 0,
      recipient: parts[2]!.toLowerCase(),
    };
  }
  if (parts.length >= 2 && /^\d+$/.test(parts[0]!)) {
    return {
      genesis: fallbackGenesis,
      epoch: Number.parseInt(parts[0]!, 10) || 0,
      recipient: parts[1]!.toLowerCase(),
    };
  }
  return { genesis: fallbackGenesis, epoch: 0, recipient: id.toLowerCase() };
}

// --- CloudApi `e2eeMailbox` namespace (7 public functions) ---

export const put = mutation({
  args: {
    workspaceId: v.string(),
    credential: v.string(),
    cliToken: v.optional(v.string()),
    id: v.string(),
    frameHex: v.string(),
    includeReceipt: v.optional(v.literal(true)),
  },
  handler: async (ctx, args) => {
    const device = await requireE2eeDeviceAccess(ctx, args);
    const ws = await ctx.db
      .query('e2eeWorkspaces')
      .withIndex('by_workspaceId', (q) => q.eq('workspaceId', args.workspaceId))
      .first();
    const genesis = ws?.genesisHash ?? '0'.repeat(64);
    const routing = parseDeliveryRouting(args.id, genesis);
    const senderHex = device.signingPublicKey ?? device.credentialHash;
    const normalizedFrame = args.frameHex.toLowerCase();
    const digestHex = await sha256HexBytes(normalizedFrame);

    const slotRow = await ctx.db
      .query('e2eeKeyMailboxSlots')
      .withIndex('by_slot', (q) =>
        q
          .eq('workspaceId', args.workspaceId)
          .eq('genesisHash', routing.genesis)
          .eq('epoch', routing.epoch)
          .eq('recipientHex', routing.recipient)
      )
      .first();

    const revision = slotRow?.repairRevision ?? 0;

    // Check existing delivery idempotency
    const existing = await ctx.db
      .query('e2eeKeyMailboxEnvelopes')
      .withIndex('by_delivery', (q) =>
        q
          .eq('workspaceId', args.workspaceId)
          .eq('genesisHash', routing.genesis)
          .eq('epoch', routing.epoch)
          .eq('senderHex', senderHex)
          .eq('deliveryId', args.id)
      )
      .first();

    const slotEnvelopes = await ctx.db
      .query('e2eeKeyMailboxEnvelopes')
      .withIndex('by_recipient', (q) =>
        q
          .eq('workspaceId', args.workspaceId)
          .eq('genesisHash', routing.genesis)
          .eq('epoch', routing.epoch)
          .eq('recipientHex', routing.recipient)
      )
      .collect();

    const activeForRevision = slotEnvelopes.filter((e) => !e.rejected && e.revision === revision);

    if (existing) {
      if (existing.frameHex !== normalizedFrame) {
        throw new Error('mailbox_delivery_id_conflict');
      }
    } else {
      if (activeForRevision.length >= MAX_ENVELOPES_PER_REVISION) {
        throw new Error('mailbox_revision_quota_exceeded');
      }
      await ctx.db.insert('e2eeKeyMailboxEnvelopes', {
        workspaceId: args.workspaceId,
        genesisHash: routing.genesis,
        epoch: routing.epoch,
        senderHex,
        recipientHex: routing.recipient,
        deliveryId: args.id,
        digestHex,
        frameHex: normalizedFrame,
        revision,
        rejected: false,
        createdAt: Date.now(),
      });
    }

    if (!slotRow) {
      await ctx.db.insert('e2eeKeyMailboxSlots', {
        workspaceId: args.workspaceId,
        genesisHash: routing.genesis,
        epoch: routing.epoch,
        recipientHex: routing.recipient,
        repairRevision: 0,
        status: 'EnvelopeStored',
        updatedAt: Date.now(),
      });
    } else {
      await ctx.db.patch(slotRow._id, {
        status:
          slotRow.reportedRevision !== undefined && slotRow.reportedRevision >= revision
            ? 'InstallationReported'
            : 'EnvelopeStored',
        updatedAt: Date.now(),
      });
    }

    if (args.includeReceipt) {
      const slotStatus = deriveSlotStatus(
        routing,
        slotRow,
        existing ? activeForRevision.length : activeForRevision.length + 1
      );
      return {
        frameHex: normalizedFrame,
        slot: slotStatus,
      };
    }
    return null;
  },
});

export const read = query({
  args: {
    workspaceId: v.string(),
    credential: v.string(),
    cliToken: v.optional(v.string()),
    id: v.string(),
  },
  handler: async (ctx, args) => {
    await requireE2eeDeviceAccess(ctx, args);
    const row = await ctx.db
      .query('e2eeKeyMailboxEnvelopes')
      .withIndex('by_workspace_deliveryId', (q) =>
        q.eq('workspaceId', args.workspaceId).eq('deliveryId', args.id)
      )
      .first();
    return row ? row.frameHex : null;
  },
});

export const fetch = query({
  args: {
    workspaceId: v.string(),
    credential: v.string(),
    cliToken: v.optional(v.string()),
    epoch: v.number(),
    cursor: v.union(v.string(), v.null()),
    limit: v.number(),
    includeSlot: v.optional(v.literal(true)),
  },
  handler: async (ctx, args) => {
    const device = await requireE2eeDeviceAccess(ctx, args);
    const ws = await ctx.db
      .query('e2eeWorkspaces')
      .withIndex('by_workspaceId', (q) => q.eq('workspaceId', args.workspaceId))
      .first();
    const genesis = ws?.genesisHash ?? '0'.repeat(64);
    const recipient = device.signingPublicKey ?? device.credentialHash;

    const allRows = await ctx.db
      .query('e2eeKeyMailboxEnvelopes')
      .withIndex('by_recipient', (q) =>
        q
          .eq('workspaceId', args.workspaceId)
          .eq('genesisHash', genesis)
          .eq('epoch', args.epoch)
          .eq('recipientHex', recipient)
      )
      .collect();

    const active = allRows.filter((r) => !r.rejected);
    const start = args.cursor ? Number.parseInt(args.cursor, 10) || 0 : 0;
    const boundedLimit = Math.max(1, Math.min(args.limit, 100));
    const page = active.slice(start, start + boundedLimit);
    const next = start + boundedLimit < active.length ? String(start + boundedLimit) : null;

    let slotStatus;
    if (args.includeSlot) {
      const slotRow = await ctx.db
        .query('e2eeKeyMailboxSlots')
        .withIndex('by_slot', (q) =>
          q
            .eq('workspaceId', args.workspaceId)
            .eq('genesisHash', genesis)
            .eq('epoch', args.epoch)
            .eq('recipientHex', recipient)
        )
        .first();
      slotStatus = deriveSlotStatus(
        { genesis, epoch: args.epoch, recipient },
        slotRow,
        active.length
      );
    }

    return {
      items: page.map((item) => ({ sender: item.senderHex, frameHex: item.frameHex })),
      next,
      ...(slotStatus ? { slot: slotStatus } : {}),
    };
  },
});

export const status = query({
  args: {
    workspaceId: v.string(),
    credential: v.string(),
    cliToken: v.optional(v.string()),
    slot: slotValidator,
  },
  handler: async (ctx, args) => {
    await requireE2eeDeviceAccess(ctx, args);
    const slotRow = await ctx.db
      .query('e2eeKeyMailboxSlots')
      .withIndex('by_slot', (q) =>
        q
          .eq('workspaceId', args.workspaceId)
          .eq('genesisHash', args.slot.genesis)
          .eq('epoch', args.slot.epoch)
          .eq('recipientHex', args.slot.recipient)
      )
      .first();

    const envs = await ctx.db
      .query('e2eeKeyMailboxEnvelopes')
      .withIndex('by_recipient', (q) =>
        q
          .eq('workspaceId', args.workspaceId)
          .eq('genesisHash', args.slot.genesis)
          .eq('epoch', args.slot.epoch)
          .eq('recipientHex', args.slot.recipient)
      )
      .collect();
    const rev = slotRow?.repairRevision ?? 0;
    const activeCount = envs.filter((e) => !e.rejected && e.revision === rev).length;
    return deriveSlotStatus(args.slot, slotRow, activeCount);
  },
});

export const batchStatus = query({
  args: {
    workspaceId: v.string(),
    credential: v.string(),
    cliToken: v.optional(v.string()),
    slots: v.array(slotValidator),
  },
  handler: async (ctx, args) => {
    await requireE2eeDeviceAccess(ctx, args);
    if (args.slots.length > MAX_BATCH_STATUS_SLOTS) {
      throw new Error(`batchStatus supports at most ${MAX_BATCH_STATUS_SLOTS} slots`);
    }
    const results = [];
    for (const slot of args.slots) {
      const slotRow = await ctx.db
        .query('e2eeKeyMailboxSlots')
        .withIndex('by_slot', (q) =>
          q
            .eq('workspaceId', args.workspaceId)
            .eq('genesisHash', slot.genesis)
            .eq('epoch', slot.epoch)
            .eq('recipientHex', slot.recipient)
        )
        .first();
      const envs = await ctx.db
        .query('e2eeKeyMailboxEnvelopes')
        .withIndex('by_recipient', (q) =>
          q
            .eq('workspaceId', args.workspaceId)
            .eq('genesisHash', slot.genesis)
            .eq('epoch', slot.epoch)
            .eq('recipientHex', slot.recipient)
        )
        .collect();
      const rev = slotRow?.repairRevision ?? 0;
      const activeCount = envs.filter((e) => !e.rejected && e.revision === rev).length;
      results.push(deriveSlotStatus(slot, slotRow, activeCount));
    }
    return results;
  },
});

export const report = mutation({
  args: {
    workspaceId: v.string(),
    credential: v.string(),
    cliToken: v.optional(v.string()),
    reportHex: v.string(),
    publicationHex: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const device = await requireE2eeDeviceAccess(ctx, args);
    const ws = await ctx.db
      .query('e2eeWorkspaces')
      .withIndex('by_workspaceId', (q) => q.eq('workspaceId', args.workspaceId))
      .first();
    const genesis = ws?.genesisHash ?? '0'.repeat(64);
    const recipient = device.signingPublicKey ?? device.credentialHash;

    // Mark latest slot for this recipient as InstallationReported
    const existingSlots = await ctx.db
      .query('e2eeKeyMailboxSlots')
      .withIndex('by_slot', (q) => q.eq('workspaceId', args.workspaceId).eq('genesisHash', genesis))
      .collect();
    const matching = existingSlots
      .filter((s) => s.recipientHex === recipient)
      .sort((a, b) => b.epoch - a.epoch);

    if (matching.length > 0) {
      const top = matching[0]!;
      await ctx.db.patch(top._id, {
        reportedRevision: top.repairRevision,
        status: 'InstallationReported',
        updatedAt: Date.now(),
      });
    } else {
      await ctx.db.insert('e2eeKeyMailboxSlots', {
        workspaceId: args.workspaceId,
        genesisHash: genesis,
        epoch: 0,
        recipientHex: recipient,
        repairRevision: 0,
        reportedRevision: 0,
        status: 'InstallationReported',
        updatedAt: Date.now(),
      });
    }
    return null;
  },
});

export const repair = mutation({
  args: {
    workspaceId: v.string(),
    credential: v.string(),
    cliToken: v.optional(v.string()),
    slot: slotValidator,
    id: v.string(),
    rejectedDigest: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireE2eeDeviceAccess(ctx, args);
    const slotRow = await ctx.db
      .query('e2eeKeyMailboxSlots')
      .withIndex('by_slot', (q) =>
        q
          .eq('workspaceId', args.workspaceId)
          .eq('genesisHash', args.slot.genesis)
          .eq('epoch', args.slot.epoch)
          .eq('recipientHex', args.slot.recipient)
      )
      .first();

    const envs = await ctx.db
      .query('e2eeKeyMailboxEnvelopes')
      .withIndex('by_recipient', (q) =>
        q
          .eq('workspaceId', args.workspaceId)
          .eq('genesisHash', args.slot.genesis)
          .eq('epoch', args.slot.epoch)
          .eq('recipientHex', args.slot.recipient)
      )
      .collect();

    for (const env of envs) {
      if (
        env.deliveryId === args.id ||
        (args.rejectedDigest && env.digestHex === args.rejectedDigest.toLowerCase())
      ) {
        await ctx.db.patch(env._id, { rejected: true });
      }
    }

    const nextRevision = (slotRow?.repairRevision ?? 0) + 1;
    if (slotRow) {
      await ctx.db.patch(slotRow._id, {
        repairRevision: nextRevision,
        status: 'NeedsEnvelope',
        updatedAt: Date.now(),
      });
    } else {
      await ctx.db.insert('e2eeKeyMailboxSlots', {
        workspaceId: args.workspaceId,
        genesisHash: args.slot.genesis,
        epoch: args.slot.epoch,
        recipientHex: args.slot.recipient,
        repairRevision: nextRevision,
        status: 'NeedsEnvelope',
        updatedAt: Date.now(),
      });
    }
    return null;
  },
});
