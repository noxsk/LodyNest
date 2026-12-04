import { action, mutation, query } from './_generated/server';
import { v } from 'convex/values';

// --- CloudApi `github` namespace (18 public functions — disabled stub; CLI uses host git credentials) ---

const GITHUB_NOT_CONFIGURED = {
  success: false as const,
  errorCode: 'installation_not_found' as const,
  errorMessage: 'GitHub App integration is disabled in self-hosted mode; local git credentials are used.',
};

export const createGitHubInstallState = action({
  args: {
    returnTarget: v.optional(v.union(v.literal('desktop'), v.literal('web'))),
    workspaceSlug: v.optional(v.string()),
    workspaceId: v.string(),
  },
  handler: async () => ({ state: '' }),
});

export const getPersonalOperationSettings = query({
  args: { workspaceId: v.string() },
  handler: async () => ({
    connected: false,
    enabled: false,
    githubLogin: null,
    githubAccountId: null,
  }),
});

export const resolveLegacyPrRepositoryIdentity = mutation({
  args: {
    workspaceId: v.string(),
    repoFullName: v.string(),
    prNumber: v.number(),
    sessionId: v.string(),
  },
  handler: async () => ({ resolved: false }),
});

export const getPrCacheVersions = query({
  args: {
    workspaceId: v.string(),
    repoFullName: v.string(),
    prNumber: v.number(),
    sessionId: v.optional(v.string()),
  },
  handler: async () => null,
});

export const getWorkspaceRepositories = query({
  args: { workspaceId: v.string() },
  handler: async () => [],
});

export const listWorkspaceReposWithStatus = query({
  args: { workspaceId: v.string() },
  handler: async () => [],
});

export const refreshPersonalGitHubProfile = action({
  args: { workspaceId: v.string() },
  handler: async () => ({ success: false }),
});

export const removeRepoFromWorkspace = mutation({
  args: { workspaceId: v.string(), repoFullName: v.string() },
  handler: async () => ({ removed: 0 }),
});

export const setPersonalOperationPreference = mutation({
  args: { workspaceId: v.string(), enabled: v.boolean() },
  handler: async () => null,
});

export const setRepoEnabled = mutation({
  args: { workspaceId: v.string(), enabled: v.boolean(), repoFullName: v.string() },
  handler: async () => ({ updated: false }),
});

export const setRepoWorktreeCleanup = mutation({
  args: { workspaceId: v.string(), repoFullName: v.string(), config: v.any() },
  handler: async () => ({ updated: false }),
});

export const setRepoWorktreeSetup = mutation({
  args: { workspaceId: v.string(), repoFullName: v.string(), config: v.any() },
  handler: async () => ({ updated: false }),
});

export const getAccessTokenByRepoNameForClient = action({
  args: { workspaceId: v.string(), repoFullName: v.string() },
  handler: async () => GITHUB_NOT_CONFIGURED,
});

export const getOperationAccessTokenByRepoNameForClient = action({
  args: {
    forceAppFallback: v.optional(v.boolean()),
    invalidatedPersonalToken: v.optional(v.string()),
    workspaceId: v.string(),
    repoFullName: v.string(),
    operation: v.union(v.literal('read'), v.literal('write')),
  },
  handler: async () => GITHUB_NOT_CONFIGURED,
});

export const getAccessTokenByRepoNameForCli = action({
  args: { workspaceId: v.string(), repoFullName: v.string(), cliToken: v.string() },
  handler: async () => GITHUB_NOT_CONFIGURED,
});

export const getCredentialPolicyForCli = action({
  args: {
    cliToken: v.string(),
    workspaceId: v.string(),
    requesterUserId: v.string(),
    machineId: v.string(),
  },
  handler: async () => ({ personalEnabled: false }),
});

export const getOperationAccessTokenByRepoNameForCli = action({
  args: {
    credentialSource: v.optional(v.union(v.literal('personal'), v.literal('app'))),
    machineId: v.optional(v.string()),
    requesterUserId: v.optional(v.string()),
    forceAppFallback: v.optional(v.boolean()),
    invalidatedPersonalToken: v.optional(v.string()),
    workspaceId: v.string(),
    repoFullName: v.string(),
    cliToken: v.string(),
    operation: v.union(v.literal('read'), v.literal('write')),
  },
  handler: async () => GITHUB_NOT_CONFIGURED,
});

export const listWorkspaceRepositoriesForCliToken = query({
  args: {
    requesterUserId: v.optional(v.string()),
    enabledOnly: v.optional(v.boolean()),
    workspaceId: v.string(),
    cliToken: v.string(),
  },
  handler: async () => ({ valid: true as const, repositories: [] }),
});
