import { mutation } from './_generated/server';
import { v } from 'convex/values';
import { resolveCliApiKey } from './lib/session';

// --- CloudApi `agentFeedback` namespace (1 public function) ---

export const submitFromCli = mutation({
  args: {
    source: v.union(v.literal('cli'), v.literal('mcp')),
    feedback: v.string(),
    systemInfo: v.object({
      cliVersion: v.string(),
      platform: v.string(),
      arch: v.string(),
    }),
    cliToken: v.string(),
  },
  handler: async (ctx, args) => {
    const key = await resolveCliApiKey(ctx, args.cliToken);
    if (!key) throw new Error('Unauthorized CLI token');
    const feedbackId = `fb_${Date.now()}`;
    await ctx.db.insert('agentFeedback', {
      feedbackId,
      userId: key.userId,
      source: args.source,
      feedback: args.feedback,
      cliVersion: args.systemInfo.cliVersion,
      platform: args.systemInfo.platform,
      arch: args.systemInfo.arch,
      createdAt: Date.now(),
    });
    return { ok: true as const, feedbackId };
  },
});
