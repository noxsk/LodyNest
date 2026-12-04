import { action } from './_generated/server';
import { v } from 'convex/values';

// --- CloudApi `githubPersonalAuthorization` namespace (2 public functions — stub) ---

export const begin = action({
  args: { workspaceId: v.string(), challenge: v.string(), callbackURL: v.string() },
  handler: async () => ({ state: '', url: '' }),
});

export const complete = action({
  args: {
    workspaceId: v.string(),
    state: v.string(),
    code: v.string(),
    verifier: v.string(),
  },
  handler: async () => ({ success: true as const }),
});
