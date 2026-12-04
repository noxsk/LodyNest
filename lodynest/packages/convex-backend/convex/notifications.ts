import { action } from './_generated/server';
import { v } from 'convex/values';

// --- CloudApi `notifications` namespace (5 public functions — M1 in-app no-op stub) ---

export const notifySessionCompleted = action({
  args: {
    sessionTitle: v.optional(v.string()),
    pullRequests: v.optional(v.any()),
    userId: v.string(),
    workspaceId: v.string(),
    sessionId: v.string(),
    occurrenceId: v.string(),
    outcome: v.optional(v.any()),
    presentation: v.optional(v.any()),
    cliToken: v.string(),
    workspaceSlug: v.string(),
  },
  handler: async () => null,
});

export const notifyPermissionRequested = action({
  args: {
    sessionTitle: v.optional(v.string()),
    toolTitle: v.optional(v.string()),
    toolKind: v.optional(v.string()),
    requestKind: v.optional(v.union(v.literal('permission'), v.literal('ask_user_question'))),
    presentation: v.optional(v.any()),
    userId: v.string(),
    workspaceId: v.string(),
    sessionId: v.string(),
    cliToken: v.string(),
    workspaceSlug: v.string(),
    deliveryVersion: v.optional(v.literal(1)),
    requestId: v.string(),
    toolCallId: v.string(),
  },
  handler: async () => null,
});

export const recordPermissionRequested = action({
  args: {
    sessionTitle: v.optional(v.string()),
    toolTitle: v.optional(v.string()),
    toolKind: v.optional(v.string()),
    requestKind: v.optional(v.union(v.literal('permission'), v.literal('ask_user_question'))),
    presentation: v.optional(v.any()),
    userId: v.string(),
    workspaceId: v.string(),
    sessionId: v.string(),
    cliToken: v.string(),
    workspaceSlug: v.string(),
    requestId: v.string(),
    toolCallId: v.string(),
  },
  handler: async () => ({ recorded: true }),
});

export const resolvePermissionRequested = action({
  args: {
    userId: v.string(),
    workspaceId: v.string(),
    sessionId: v.string(),
    cliToken: v.string(),
    requestId: v.string(),
    toolCallId: v.string(),
  },
  handler: async () => ({ updated: true }),
});

export const syncLiveActivitySummary = action({
  args: {
    permissionAlert: v.optional(v.object({ body: v.string(), title: v.string() })),
    userId: v.string(),
    workspaceId: v.string(),
    updatedAt: v.number(),
    cliToken: v.string(),
    items: v.array(v.any()),
    statusCounts: v.object({
      permission: v.number(),
      question: v.number(),
      running: v.number(),
      unread: v.number(),
    }),
    activityId: v.string(),
    totalCount: v.number(),
  },
  handler: async () => ({ sent: false, reason: 'push_disabled_in_selfhost_m1' }),
});
