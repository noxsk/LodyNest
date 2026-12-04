import { mutation, query } from './_generated/server';
import { v } from 'convex/values';
import { getAuthenticatedUser, resolveCliApiKey } from './lib/session';

type UsageRange = 'month' | 'day' | 'week' | 'total';

const DAY_MS = 24 * 3600_000;

function utcDayStart(ts: number): number {
  return Math.floor(ts / DAY_MS) * DAY_MS;
}

function rangeBounds(range: UsageRange, now: number): { startMs: number; endMs: number } {
  const endMs = now;
  if (range === 'day') return { startMs: now - DAY_MS, endMs };
  if (range === 'week') return { startMs: now - 7 * DAY_MS, endMs };
  if (range === 'month') return { startMs: now - 30 * DAY_MS, endMs };
  return { startMs: 0, endMs };
}

function aggregateSummary(
  workspaceId: string,
  range: UsageRange,
  rows: Array<{
    userId: string;
    inputTokens: number;
    outputTokens: number;
    cacheReadInputTokens: number;
    cacheCreationInputTokens: number;
    reasoningOutputTokens: number;
    costUSD: number;
    modelUsageJson: string;
    updatedAt: number;
  }>,
  now: number
) {
  const { startMs } = rangeBounds(range, now);
  const filtered = rows.filter((r) => r.updatedAt >= startMs);

  let totalTokens = 0;
  let totalCostUSD = 0;
  const totalModelUsage: Record<string, Record<string, number>> = {};
  const byUserMap = new Map<
    string,
    { userId: string; tokens: number; costUSD: number; modelUsage: Record<string, Record<string, number>> }
  >();

  for (const row of filtered) {
    const tokens =
      row.inputTokens +
      row.outputTokens +
      row.cacheReadInputTokens +
      row.cacheCreationInputTokens +
      row.reasoningOutputTokens;
    totalTokens += tokens;
    totalCostUSD += row.costUSD;

    const modelUsage = JSON.parse(row.modelUsageJson) as Record<string, Record<string, number>>;
    let userEntry = byUserMap.get(row.userId);
    if (!userEntry) {
      userEntry = { userId: row.userId, tokens: 0, costUSD: 0, modelUsage: {} };
      byUserMap.set(row.userId, userEntry);
    }
    userEntry.tokens += tokens;
    userEntry.costUSD += row.costUSD;

    for (const [modelId, usage] of Object.entries(modelUsage)) {
      for (const target of [totalModelUsage, userEntry.modelUsage]) {
        const prev = target[modelId] ?? {
          inputTokens: 0,
          outputTokens: 0,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 0,
          reasoningOutputTokens: 0,
          costUSD: 0,
          webSearchRequests: 0,
        };
        prev.inputTokens += usage.inputTokens ?? 0;
        prev.outputTokens += usage.outputTokens ?? 0;
        prev.cacheReadInputTokens += usage.cacheReadInputTokens ?? 0;
        prev.cacheCreationInputTokens += usage.cacheCreationInputTokens ?? 0;
        prev.reasoningOutputTokens += usage.reasoningOutputTokens ?? 0;
        prev.costUSD += usage.costUSD ?? 0;
        prev.webSearchRequests += usage.webSearchRequests ?? 0;
        target[modelId] = prev;
      }
    }
  }

  return {
    workspaceId,
    range,
    totals: {
      tokens: totalTokens,
      costUSD: totalCostUSD,
      modelUsage: totalModelUsage,
    },
    byUser: Array.from(byUserMap.values()),
  };
}

function buildTimeline(
  workspaceId: string,
  range: UsageRange,
  granularity: 'hour' | 'day' | undefined,
  rows: Array<{
    userId: string;
    inputTokens: number;
    outputTokens: number;
    cacheReadInputTokens: number;
    cacheCreationInputTokens: number;
    reasoningOutputTokens: number;
    costUSD: number;
    modelUsageJson: string;
    updatedAt: number;
  }>,
  now: number
) {
  const { startMs, endMs } = rangeBounds(range, now);
  const bucketSizeMs =
    granularity === 'hour' || range === 'day' ? 3600_000 : DAY_MS;
  const filtered = rows.filter((r) => r.updatedAt >= startMs && r.updatedAt <= endMs);

  const bucketsMap = new Map<
    number,
    {
      bucketStartMs: number;
      bucketLabel: string;
      tokens: number;
      costUSD: number;
      byModel: Map<string, { modelId: string; tokens: number; costUSD: number }>;
      byUser: Map<string, { userId: string; tokens: number; costUSD: number }>;
    }
  >();

  let totalTokens = 0;
  let totalCostUSD = 0;
  const breakdown = {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
    reasoningOutputTokens: 0,
  };
  const users: Record<string, { name?: string; email?: string; image?: string | null }> = {};

  for (const row of filtered) {
    const tokens =
      row.inputTokens +
      row.outputTokens +
      row.cacheReadInputTokens +
      row.cacheCreationInputTokens +
      row.reasoningOutputTokens;
    totalTokens += tokens;
    totalCostUSD += row.costUSD;
    breakdown.inputTokens += row.inputTokens;
    breakdown.outputTokens += row.outputTokens;
    breakdown.cacheReadInputTokens += row.cacheReadInputTokens;
    breakdown.cacheCreationInputTokens += row.cacheCreationInputTokens;
    breakdown.reasoningOutputTokens += row.reasoningOutputTokens;
    users[row.userId] = users[row.userId] ?? { image: null };

    const bucketStart = Math.floor(row.updatedAt / bucketSizeMs) * bucketSizeMs;
    let bucket = bucketsMap.get(bucketStart);
    if (!bucket) {
      bucket = {
        bucketStartMs: bucketStart,
        bucketLabel: new Date(bucketStart).toISOString().slice(0, bucketSizeMs === DAY_MS ? 10 : 13),
        tokens: 0,
        costUSD: 0,
        byModel: new Map(),
        byUser: new Map(),
      };
      bucketsMap.set(bucketStart, bucket);
    }
    bucket.tokens += tokens;
    bucket.costUSD += row.costUSD;

    const u = bucket.byUser.get(row.userId) ?? { userId: row.userId, tokens: 0, costUSD: 0 };
    u.tokens += tokens;
    u.costUSD += row.costUSD;
    bucket.byUser.set(row.userId, u);

    const modelUsage = JSON.parse(row.modelUsageJson) as Record<string, Record<string, number>>;
    for (const [modelId, mu] of Object.entries(modelUsage)) {
      const mTokens =
        (mu.inputTokens ?? 0) +
        (mu.outputTokens ?? 0) +
        (mu.cacheReadInputTokens ?? 0) +
        (mu.cacheCreationInputTokens ?? 0) +
        (mu.reasoningOutputTokens ?? 0);
      const m = bucket.byModel.get(modelId) ?? { modelId, tokens: 0, costUSD: 0 };
      m.tokens += mTokens;
      m.costUSD += mu.costUSD ?? 0;
      bucket.byModel.set(modelId, m);
    }
  }

  const buckets = Array.from(bucketsMap.values())
    .sort((a, b) => a.bucketStartMs - b.bucketStartMs)
    .map((b) => ({
      bucketStartMs: b.bucketStartMs,
      bucketLabel: b.bucketLabel,
      tokens: b.tokens,
      costUSD: b.costUSD,
      byModel: Array.from(b.byModel.values()),
      byUser: Array.from(b.byUser.values()),
    }));

  return {
    workspaceId,
    range,
    startMs,
    endMs,
    bucketSizeMs,
    totals: { tokens: totalTokens, costUSD: totalCostUSD, breakdown },
    users,
    buckets,
  };
}

// --- CloudApi `usage` namespace (7 public functions) ---

export const getWorkspaceUsageSummary = query({
  args: {
    workspaceId: v.string(),
    range: v.union(v.literal('month'), v.literal('day'), v.literal('week'), v.literal('total')),
  },
  handler: async (ctx, args) => {
    await getAuthenticatedUser(ctx);
    const rows = await ctx.db
      .query('sessionUsage')
      .withIndex('by_workspace', (q) => q.eq('workspaceId', args.workspaceId))
      .collect();
    return aggregateSummary(args.workspaceId, args.range, rows, Date.now());
  },
});

export const getWorkspaceUsageTimeline = query({
  args: {
    workspaceId: v.string(),
    range: v.union(v.literal('month'), v.literal('day'), v.literal('week'), v.literal('total')),
    granularity: v.optional(v.union(v.literal('hour'), v.literal('day'))),
  },
  handler: async (ctx, args) => {
    await getAuthenticatedUser(ctx);
    const rows = await ctx.db
      .query('sessionUsage')
      .withIndex('by_workspace', (q) => q.eq('workspaceId', args.workspaceId))
      .collect();
    return buildTimeline(args.workspaceId, args.range, args.granularity, rows, Date.now());
  },
});

export const getWorkspaceUsageCalendar = query({
  args: { workspaceId: v.string() },
  handler: async (ctx, args) => {
    await getAuthenticatedUser(ctx);
    const now = Date.now();
    const todayStart = utcDayStart(now);
    const startMs = todayStart - 89 * DAY_MS;
    const rows = await ctx.db
      .query('sessionUsage')
      .withIndex('by_workspace', (q) => q.eq('workspaceId', args.workspaceId))
      .collect();

    const byDay = new Map<number, { tokens: number; costUSD: number }>();
    for (const r of rows) {
      const prev = byDay.get(r.dayStartMs) ?? { tokens: 0, costUSD: 0 };
      prev.tokens +=
        r.inputTokens +
        r.outputTokens +
        r.cacheReadInputTokens +
        r.cacheCreationInputTokens +
        r.reasoningOutputTokens;
      prev.costUSD += r.costUSD;
      byDay.set(r.dayStartMs, prev);
    }

    const days = [];
    for (let ts = startMs; ts <= todayStart; ts += DAY_MS) {
      const entry = byDay.get(ts);
      days.push({
        dayStartMs: ts,
        date: new Date(ts).toISOString().slice(0, 10),
        tokens: entry?.tokens ?? 0,
        costUSD: entry?.costUSD ?? 0,
        isFuture: ts > todayStart,
      });
    }

    return {
      workspaceId: args.workspaceId,
      timezone: 'UTC' as const,
      startMs,
      endMs: todayStart + DAY_MS,
      days,
    };
  },
});

export const getWorkspaceUsageDay = query({
  args: { workspaceId: v.string(), dayStartMs: v.number() },
  handler: async (ctx, args) => {
    await getAuthenticatedUser(ctx);
    const rows = await ctx.db
      .query('sessionUsage')
      .withIndex('by_workspace_day', (q) =>
        q.eq('workspaceId', args.workspaceId).eq('dayStartMs', args.dayStartMs)
      )
      .collect();

    const totals = {
      tokens: 0,
      costUSD: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: 0,
      reasoningOutputTokens: 0,
      webSearchRequests: 0,
    };
    const byModel = new Map<string, { modelId: string; tokens: number; costUSD: number }>();
    const byUser = new Map<string, { userId: string; tokens: number; costUSD: number }>();
    const users: Record<string, { name?: string; email?: string; image?: string | null }> = {};

    for (const r of rows) {
      const t =
        r.inputTokens +
        r.outputTokens +
        r.cacheReadInputTokens +
        r.cacheCreationInputTokens +
        r.reasoningOutputTokens;
      totals.tokens += t;
      totals.costUSD += r.costUSD;
      totals.inputTokens += r.inputTokens;
      totals.outputTokens += r.outputTokens;
      totals.cacheReadInputTokens += r.cacheReadInputTokens;
      totals.cacheCreationInputTokens += r.cacheCreationInputTokens;
      totals.reasoningOutputTokens += r.reasoningOutputTokens;
      users[r.userId] = users[r.userId] ?? { image: null };

      const u = byUser.get(r.userId) ?? { userId: r.userId, tokens: 0, costUSD: 0 };
      u.tokens += t;
      u.costUSD += r.costUSD;
      byUser.set(r.userId, u);

      const mu = JSON.parse(r.modelUsageJson) as Record<string, Record<string, number>>;
      for (const [modelId, mData] of Object.entries(mu)) {
        totals.webSearchRequests += mData.webSearchRequests ?? 0;
        const mt =
          (mData.inputTokens ?? 0) +
          (mData.outputTokens ?? 0) +
          (mData.cacheReadInputTokens ?? 0) +
          (mData.cacheCreationInputTokens ?? 0) +
          (mData.reasoningOutputTokens ?? 0);
        const m = byModel.get(modelId) ?? { modelId, tokens: 0, costUSD: 0 };
        m.tokens += mt;
        m.costUSD += mData.costUSD ?? 0;
        byModel.set(modelId, m);
      }
    }

    return {
      workspaceId: args.workspaceId,
      dayStartMs: args.dayStartMs,
      date: new Date(args.dayStartMs).toISOString().slice(0, 10),
      totals,
      byModel: Array.from(byModel.values()),
      byUser: Array.from(byUser.values()),
      users,
    };
  },
});

export const getWorkspaceUsageSummaryBundleFromCliToken = query({
  args: { workspaceId: v.string(), cliToken: v.string() },
  handler: async (ctx, args) => {
    const key = await resolveCliApiKey(ctx, args.cliToken);
    if (!key) throw new Error('Unauthorized');
    const now = Date.now();
    const rows = await ctx.db
      .query('sessionUsage')
      .withIndex('by_workspace', (q) => q.eq('workspaceId', args.workspaceId))
      .collect();
    return {
      workspaceId: args.workspaceId,
      endMs: now,
      total: aggregateSummary(args.workspaceId, 'total', rows, now),
      day: aggregateSummary(args.workspaceId, 'day', rows, now),
      week: aggregateSummary(args.workspaceId, 'week', rows, now),
      month: aggregateSummary(args.workspaceId, 'month', rows, now),
    };
  },
});

export const getWorkspaceUsageTimelineFromCliToken = query({
  args: {
    workspaceId: v.string(),
    cliToken: v.string(),
    range: v.union(v.literal('month'), v.literal('day'), v.literal('week'), v.literal('total')),
  },
  handler: async (ctx, args) => {
    const key = await resolveCliApiKey(ctx, args.cliToken);
    if (!key) throw new Error('Unauthorized');
    const rows = await ctx.db
      .query('sessionUsage')
      .withIndex('by_workspace', (q) => q.eq('workspaceId', args.workspaceId))
      .collect();
    return buildTimeline(args.workspaceId, args.range, undefined, rows, Date.now());
  },
});

export const upsertSessionUsageFromCli = mutation({
  args: {
    usage: v.object({
      cacheCreationInputTokens: v.optional(v.number()),
      reasoningOutputTokens: v.optional(v.number()),
      costUSD: v.optional(v.number()),
      contextWindow: v.optional(v.number()),
      inputTokens: v.number(),
      outputTokens: v.number(),
      cacheReadInputTokens: v.number(),
    }),
    userId: v.string(),
    workspaceId: v.string(),
    sessionId: v.string(),
    machineId: v.string(),
    acpSessionId: v.string(),
    cliType: v.string(),
    modelUsage: v.any(),
    cliToken: v.string(),
  },
  handler: async (ctx, args) => {
    const key = await resolveCliApiKey(ctx, args.cliToken);
    if (!key) return { success: false };

    const now = Date.now();
    const existing = await ctx.db
      .query('sessionUsage')
      .withIndex('by_workspace_session', (q) =>
        q
          .eq('workspaceId', args.workspaceId)
          .eq('sessionId', args.sessionId)
          .eq('acpSessionId', args.acpSessionId)
      )
      .first();

    const record = {
      workspaceId: args.workspaceId,
      userId: args.userId,
      sessionId: args.sessionId,
      machineId: args.machineId,
      acpSessionId: args.acpSessionId,
      cliType: args.cliType,
      inputTokens: args.usage.inputTokens,
      outputTokens: args.usage.outputTokens,
      cacheReadInputTokens: args.usage.cacheReadInputTokens,
      cacheCreationInputTokens: args.usage.cacheCreationInputTokens ?? 0,
      reasoningOutputTokens: args.usage.reasoningOutputTokens ?? 0,
      costUSD: args.usage.costUSD ?? 0,
      modelUsageJson: JSON.stringify(args.modelUsage ?? {}),
      dayStartMs: utcDayStart(now),
      updatedAt: now,
    };

    if (existing) {
      await ctx.db.patch(existing._id, record);
    } else {
      await ctx.db.insert('sessionUsage', record);
    }
    return { success: true };
  },
});
