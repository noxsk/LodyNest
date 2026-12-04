import { mutation, query } from './_generated/server';
import { v } from 'convex/values';
import { randomHex, sha256HexBytes } from './lib/e2eeAuth';
import { getAuthenticatedUser, requireAuthenticatedUser } from './lib/session';

const MAX_READ_ENTRIES_IDS = 8;
const MAX_READ_ENTRIES_BYTES = 256 * 1024;

const ciphertextDtoValidator = v.object({
  entryId: v.string(),
  revision: v.number(),
  ciphertext: v.string(),
});

const indexVersionValidator = v.object({
  revision: v.number(),
  digest: v.string(),
});

// --- CloudApi `e2eeRecoveryVault` namespace (11 public functions) ---

export const hasAccountVault = query({
  args: {},
  handler: async (ctx) => {
    const user = await getAuthenticatedUser(ctx);
    if (!user) return { exists: false };
    const row = await ctx.db
      .query('e2eeRecoveryVaultIndex')
      .withIndex('by_account', (q) => q.eq('accountId', user.userId))
      .first();
    return { exists: row !== null };
  },
});

export const replacementState = query({
  args: {},
  handler: async (ctx) => {
    const user = await requireAuthenticatedUser(ctx);
    const rows = await ctx.db
      .query('e2eeRecoveryVaultIndex')
      .withIndex('by_account', (q) => q.eq('accountId', user.userId))
      .collect();
    if (rows.length === 0) {
      return { current: null, replacing: null };
    }
    const primary = rows.find((r) => r.ciphertextHex.length > 0) ?? rows[0]!;
    return {
      current: primary.ciphertextHex.length > 0 ? primary.vaultId : null,
      replacing: primary.replacingVaultId ?? null,
    };
  },
});

export const reserveReplacementVault = mutation({
  args: { vaultId: v.string() },
  handler: async (ctx, args) => {
    const user = await requireAuthenticatedUser(ctx);
    const existing = await ctx.db
      .query('e2eeRecoveryVaultIndex')
      .withIndex('by_account', (q) => q.eq('accountId', user.userId))
      .first();

    const now = Date.now();
    if (existing) {
      await ctx.db.patch(existing._id, {
        replacingVaultId: args.vaultId,
        updatedAt: now,
      });
    } else {
      await ctx.db.insert('e2eeRecoveryVaultIndex', {
        accountId: user.userId,
        vaultId: args.vaultId,
        entryId: 'index',
        revision: 0,
        digestHex: '',
        ciphertextHex: '',
        referencedEntryIds: [],
        replacingVaultId: args.vaultId,
        updatedAt: now,
      });
    }

    await ctx.db.insert('accountSecurityEvents', {
      accountId: user.userId,
      eventId: `sec_${randomHex(10)}`,
      kind: 'vault_replacement_reserved',
      occurredAt: now,
    });

    return { ok: true as const };
  },
});

export const finishReplacement = mutation({
  args: { oldVaultId: v.string(), newVaultId: v.string() },
  handler: async (ctx, args) => {
    const user = await requireAuthenticatedUser(ctx);
    const now = Date.now();

    const oldIndex = await ctx.db
      .query('e2eeRecoveryVaultIndex')
      .withIndex('by_account_vault', (q) =>
        q.eq('accountId', user.userId).eq('vaultId', args.oldVaultId)
      )
      .first();
    if (oldIndex && args.oldVaultId !== args.newVaultId) {
      await ctx.db.delete(oldIndex._id);
    }

    const oldEntries = await ctx.db
      .query('e2eeRecoveryVaultEntries')
      .withIndex('by_account_vault', (q) =>
        q.eq('accountId', user.userId).eq('vaultId', args.oldVaultId)
      )
      .collect();
    if (args.oldVaultId !== args.newVaultId) {
      for (const entry of oldEntries) {
        await ctx.db.delete(entry._id);
      }
    }

    const newIndex = await ctx.db
      .query('e2eeRecoveryVaultIndex')
      .withIndex('by_account_vault', (q) =>
        q.eq('accountId', user.userId).eq('vaultId', args.newVaultId)
      )
      .first();
    if (newIndex) {
      await ctx.db.patch(newIndex._id, {
        replacingVaultId: undefined,
        updatedAt: now,
      });
    }

    await ctx.db.insert('accountSecurityEvents', {
      accountId: user.userId,
      eventId: `sec_${randomHex(10)}`,
      kind: 'vault_replacement_finished',
      occurredAt: now,
    });

    return { ok: true as const };
  },
});

export const abandonReplacement = mutation({
  args: { vaultId: v.string() },
  handler: async (ctx, args) => {
    const user = await requireAuthenticatedUser(ctx);
    const rows = await ctx.db
      .query('e2eeRecoveryVaultIndex')
      .withIndex('by_account', (q) => q.eq('accountId', user.userId))
      .collect();
    for (const row of rows) {
      if (row.replacingVaultId === args.vaultId) {
        await ctx.db.patch(row._id, { replacingVaultId: undefined, updatedAt: Date.now() });
      }
      if (row.vaultId === args.vaultId && row.ciphertextHex === '') {
        await ctx.db.delete(row._id);
      }
    }
    return { ok: true as const };
  },
});

export const putImmutable = mutation({
  args: {
    vaultId: v.string(),
    entry: ciphertextDtoValidator,
  },
  handler: async (ctx, args) => {
    const user = await requireAuthenticatedUser(ctx);
    const normalized = args.entry.ciphertext.toLowerCase();
    const existing = await ctx.db
      .query('e2eeRecoveryVaultEntries')
      .withIndex('by_account_vault_entry', (q) =>
        q
          .eq('accountId', user.userId)
          .eq('vaultId', args.vaultId)
          .eq('entryId', args.entry.entryId)
      )
      .first();

    if (existing) {
      if (existing.ciphertextHex !== normalized || existing.revision !== args.entry.revision) {
        throw new Error('recovery_vault_immutable_entry_conflict');
      }
      return { ok: true as const };
    }

    await ctx.db.insert('e2eeRecoveryVaultEntries', {
      accountId: user.userId,
      vaultId: args.vaultId,
      entryId: args.entry.entryId,
      revision: args.entry.revision,
      ciphertextHex: normalized,
      createdAt: Date.now(),
    });
    return { ok: true as const };
  },
});

export const readEntry = query({
  args: {
    vaultId: v.string(),
    entryId: v.string(),
  },
  handler: async (ctx, args) => {
    const user = await requireAuthenticatedUser(ctx);
    const row = await ctx.db
      .query('e2eeRecoveryVaultEntries')
      .withIndex('by_account_vault_entry', (q) =>
        q
          .eq('accountId', user.userId)
          .eq('vaultId', args.vaultId)
          .eq('entryId', args.entryId)
      )
      .first();
    if (!row) return null;
    return {
      entryId: row.entryId,
      revision: row.revision,
      ciphertext: row.ciphertextHex,
    };
  },
});

export const readEntries = query({
  args: {
    vaultId: v.string(),
    entryIds: v.array(v.string()),
  },
  handler: async (ctx, args) => {
    const user = await requireAuthenticatedUser(ctx);
    const distinct = new Set(args.entryIds);
    if (distinct.size > MAX_READ_ENTRIES_IDS) {
      throw new Error(`readEntries bounded to at most ${MAX_READ_ENTRIES_IDS} distinct ids`);
    }

    let totalBytes = 0;
    const result = [];
    for (const entryId of args.entryIds) {
      const row = await ctx.db
        .query('e2eeRecoveryVaultEntries')
        .withIndex('by_account_vault_entry', (q) =>
          q.eq('accountId', user.userId).eq('vaultId', args.vaultId).eq('entryId', entryId)
        )
        .first();
      if (!row) {
        result.push(null);
      } else {
        totalBytes += row.ciphertextHex.length / 2;
        if (totalBytes > MAX_READ_ENTRIES_BYTES) {
          throw new Error('readEntries exceeded 256 KiB combined ciphertext limit');
        }
        result.push({
          entryId: row.entryId,
          revision: row.revision,
          ciphertext: row.ciphertextHex,
        });
      }
    }
    return result;
  },
});

export const readIndex = query({
  args: { vaultId: v.string() },
  handler: async (ctx, args) => {
    const user = await requireAuthenticatedUser(ctx);
    const row = await ctx.db
      .query('e2eeRecoveryVaultIndex')
      .withIndex('by_account_vault', (q) =>
        q.eq('accountId', user.userId).eq('vaultId', args.vaultId)
      )
      .first();
    if (!row || !row.ciphertextHex) return null;
    return {
      entryId: row.entryId,
      revision: row.revision,
      ciphertext: row.ciphertextHex,
    };
  },
});

export const compareAndSwapIndex = mutation({
  args: {
    vaultId: v.string(),
    expected: v.union(v.null(), indexVersionValidator),
    next: ciphertextDtoValidator,
    referencedEntryIds: v.array(v.string()),
  },
  handler: async (ctx, args) => {
    const user = await requireAuthenticatedUser(ctx);

    // Every referenced entry must exist in the same transaction
    for (const entryId of args.referencedEntryIds) {
      const entry = await ctx.db
        .query('e2eeRecoveryVaultEntries')
        .withIndex('by_account_vault_entry', (q) =>
          q.eq('accountId', user.userId).eq('vaultId', args.vaultId).eq('entryId', entryId)
        )
        .first();
      if (!entry) {
        throw new Error(`recovery_vault_missing_referenced_entry:${entryId}`);
      }
    }

    const existing = await ctx.db
      .query('e2eeRecoveryVaultIndex')
      .withIndex('by_account_vault', (q) =>
        q.eq('accountId', user.userId).eq('vaultId', args.vaultId)
      )
      .first();

    const hasExisting = existing !== null && existing.ciphertextHex.length > 0;
    const expectedMatch =
      (!hasExisting && args.expected === null) ||
      (hasExisting &&
        args.expected !== null &&
        existing!.revision === args.expected.revision &&
        existing!.digestHex === args.expected.digest.toLowerCase());

    if (!expectedMatch) {
      return { outcome: 'Conflict' as const };
    }

    const normalizedHex = args.next.ciphertext.toLowerCase();
    const nextDigest = await sha256HexBytes(normalizedHex);
    const now = Date.now();

    if (existing) {
      await ctx.db.patch(existing._id, {
        entryId: args.next.entryId,
        revision: args.next.revision,
        digestHex: nextDigest,
        ciphertextHex: normalizedHex,
        referencedEntryIds: args.referencedEntryIds,
        updatedAt: now,
      });
    } else {
      await ctx.db.insert('e2eeRecoveryVaultIndex', {
        accountId: user.userId,
        vaultId: args.vaultId,
        entryId: args.next.entryId,
        revision: args.next.revision,
        digestHex: nextDigest,
        ciphertextHex: normalizedHex,
        referencedEntryIds: args.referencedEntryIds,
        updatedAt: now,
      });
    }

    return { outcome: 'Committed' as const };
  },
});

export const deleteUnreferenced = mutation({
  args: {
    vaultId: v.string(),
    entryId: v.string(),
    expectedIndex: indexVersionValidator,
  },
  handler: async (ctx, args) => {
    const user = await requireAuthenticatedUser(ctx);
    const indexRow = await ctx.db
      .query('e2eeRecoveryVaultIndex')
      .withIndex('by_account_vault', (q) =>
        q.eq('accountId', user.userId).eq('vaultId', args.vaultId)
      )
      .first();

    if (
      !indexRow ||
      indexRow.revision !== args.expectedIndex.revision ||
      indexRow.digestHex !== args.expectedIndex.digest.toLowerCase()
    ) {
      throw new Error('recovery_vault_index_mismatch');
    }

    if (indexRow.referencedEntryIds.includes(args.entryId)) {
      throw new Error('recovery_vault_entry_still_referenced');
    }

    const entry = await ctx.db
      .query('e2eeRecoveryVaultEntries')
      .withIndex('by_account_vault_entry', (q) =>
        q
          .eq('accountId', user.userId)
          .eq('vaultId', args.vaultId)
          .eq('entryId', args.entryId)
      )
      .first();
    if (entry) {
      await ctx.db.delete(entry._id);
    }
    return { ok: true as const };
  },
});
