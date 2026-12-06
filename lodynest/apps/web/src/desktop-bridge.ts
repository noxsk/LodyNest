/**
 * Typed bridge injected by `@lodynest/desktop` preload (`window.__LODYNEST_DESKTOP__`).
 * Absent in regular web browsers so components gracefully degrade to single-origin Web mode.
 */
export interface DesktopServerProfileSummary {
  id: string;
  name: string;
  publicOrigin: string;
  tailscaleOrigin?: string;
  caFingerprintHuman: string;
  preferTailscale: boolean;
}

export interface DesktopConnectionState {
  mode: 'local' | 'cloud';
  activeProfileId: string | null;
  activeOrigin: string | null;
  /** True when the unified Desktop bundle embeds the full offline Local Mode runtime. */
  localRuntimeAvailable?: boolean;
  profiles: DesktopServerProfileSummary[];
}

export type DesktopMigrationCategory =
  | 'conversations'
  | 'dailyNotes'
  | 'catalog'
  | 'schedules'
  | 'tasks'
  | 'comments'
  | 'files';

export type DesktopConflictReason =
  | 'divergent-history'
  | 'unrelated-same-id'
  | 'deleted-in-target'
  | 'catalog-value-conflict'
  | 'file-content-conflict';

export type DesktopConflictResolution = 'merge' | 'keep-source' | 'keep-target' | 'keep-both';

export interface DesktopMigrationWorkspaceSummary {
  workspaceId: string;
  name: string;
  slug: string;
  conversations: number;
  dailyNotes: number;
  schedules: number;
  tasks: number;
  catalogEntries: number;
  repoExists: boolean;
}

export interface DesktopMigrationInstallation {
  id: string;
  kind: 'lody' | 'lodynest';
  label: string;
  dataDir: string;
  electronUserDataDir?: string;
  exists: boolean;
  daemonRunning: boolean;
  daemonPid: number | null;
  workspaces: DesktopMigrationWorkspaceSummary[];
  fileCount: number;
}

export interface DesktopMigrationConflict {
  id: string;
  category: DesktopMigrationCategory;
  label: string;
  reason: DesktopConflictReason;
  sourceSummary: string;
  targetSummary: string;
  allowedResolutions: DesktopConflictResolution[];
  defaultResolution: DesktopConflictResolution;
}

export interface DesktopMigrationPlan {
  planId: string;
  sourceDir: string;
  targetDir: string;
  sourceWorkspaceId: string;
  targetWorkspaceId: string;
  sourceWorkspaceName: string;
  targetWorkspaceName: string;
  targetWillInitialize: boolean;
  sourceDaemonRunning: boolean;
  targetDaemonRunning: boolean;
  willRestartToApply: boolean;
  includeFiles: boolean;
  counts: Array<{
    category: DesktopMigrationCategory;
    add: number;
    merge: number;
    unchanged: number;
    conflicts: number;
  }>;
  totals: {
    add: number;
    merge: number;
    unchanged: number;
    conflicts: number;
  };
  conflicts: DesktopMigrationConflict[];
  warnings: string[];
}

export interface DesktopMigrationResult {
  ok: true;
  sourceDir: string;
  targetDir: string;
  sourceWorkspaceId: string;
  targetWorkspaceId: string;
  backupDir: string | null;
  applied: {
    added: number;
    merged: number;
    overwritten: number;
    keptBoth: number;
    skipped: number;
    filesCopied: number;
  };
  conflictsResolved: number;
  finishedAt: string;
}

export type DesktopLastMigrationOutcome =
  | { status: 'ok'; result: DesktopMigrationResult }
  | { status: 'error'; error: string; finishedAt: string };

export interface DesktopMigrationInfo {
  activeDataDir: string;
  activeMode: 'local' | 'cloud';
  activeProfileId: string | null;
  isolated: boolean;
  installations: DesktopMigrationInstallation[];
  lastOutcome: DesktopLastMigrationOutcome | null;
}

export interface DesktopHostEndpoint {
  kind: 'public' | 'tailscale' | 'lan' | 'local';
  label: string;
  host: string;
  origin: string;
  bootstrapUri?: string;
}

export interface DesktopHostInvite {
  code: string;
  maxUses: number;
  used: number;
  createdAt: string;
  expiresAt: string | null;
}

export interface DesktopHostPreferences {
  version: 1;
  enabled: boolean;
  port: number;
  name?: string;
  publicHost?: string;
  withLocalAgent: boolean;
}

export interface DesktopHostStateSnapshot {
  status: 'stopped' | 'starting' | 'running' | 'stopping' | 'error';
  phase:
    | 'stopped'
    | 'initializing'
    | 'downloading-convex'
    | 'starting-convex'
    | 'deploying-convex'
    | 'starting-gateway'
    | 'bootstrapping-agent'
    | 'running'
    | 'stopping'
    | 'error';
  statusMessage: string;
  dataDir: string;
  initialized: boolean;
  serverName: string;
  port: number;
  listenHost: string;
  publicHost: string;
  publicOrigin: string | null;
  localOrigin: string | null;
  caCertPath: string | null;
  caFingerprintHuman: string | null;
  caFingerprintHex: string | null;
  bootstrapUri: string | null;
  endpoints: DesktopHostEndpoint[];
  adminEmail: string | null;
  initialAdminPassword: string | null;
  invites: DesktopHostInvite[];
  downloadProgress: {
    downloadedBytes: number;
    totalBytes: number | null;
    percent: number | null;
  } | null;
  convexDeployed: boolean;
  convexBinaryPath: string | null;
  agent: {
    enabled: boolean;
    state: 'stopped' | 'bootstrapping' | 'running' | 'missing' | 'failed';
    machineName: string;
    pid: number | null;
    dataDir: string;
    lastError?: string;
  };
  error: string | null;
  preferences: DesktopHostPreferences;
  cloudCliAvailable: boolean;
  convexBundleAvailable: boolean;
}

export interface DesktopStartHostInput {
  port?: number;
  name?: string;
  publicHost?: string;
  withLocalAgent?: boolean;
}

export type DesktopMeshGrantScope =
  | { kind: 'session'; workspaceId: string; sessionId: string }
  | { kind: 'selectedSessions'; workspaceId: string; sessionIds: string[] }
  | {
      kind: 'workspace';
      workspaceId: string;
      sessionIdsSnapshot: string[];
      includeFutureSessions: boolean;
    };

export interface DesktopMeshGrantCapabilities {
  read: boolean;
  propose: boolean;
  execute: boolean;
  executeToolPolicy: 'owner-approve-sensitive' | 'inherit-session';
  hostTerminal: boolean;
  hostFiles: boolean;
}

export interface DesktopMeshGrant {
  grantId: string;
  networkId: string;
  ownerAccountId: string;
  granteeAccountId: string;
  granteeMembershipId: string;
  scope: DesktopMeshGrantScope;
  capabilities: DesktopMeshGrantCapabilities;
  transportPolicy: 'direct-or-relay' | 'relay-only';
  version: number;
  issuedAt: number;
  expiresAt?: number;
  revoked: boolean;
  signerDeviceId: string;
  signature: string;
}

export interface DesktopMeshActivePairing {
  pairUri: string;
  lookupId: string;
  lanShortCode?: string;
  pairSessionId?: string;
  expiresAt: number;
}

export interface DesktopMeshStateSnapshot {
  running: boolean;
  initialized: boolean;
  networkId: string | null;
  networkName: string | null;
  networkMode: 'personal' | 'team' | null;
  accountId: string | null;
  deviceId: string | null;
  deviceFingerprint: string | null;
  deviceName: string;
  deviceClass: string;
  centerRole: 'primary' | 'standby' | 'recovery-readonly' | null;
  listenPort: number | null;
  centerEndpoints: string[];
  caFingerprint: string | null;
  controlTerm: number;
  latestSeq: number;
  loopbackOrigin: string | null;
  loopbackToken: string | null;
  relayConnected: boolean;
  devicesCount: number;
  accountsCount: number;
  grantsCount: number;
  preferences: { version: 1; enabled: boolean; port: number; deviceName?: string };
  devices: Array<{
    deviceId: string;
    fingerprint: string;
    accountId: string;
    deviceName: string;
    deviceClass: string;
    generation: string;
    active: boolean;
    locallyBlocked: boolean;
  }>;
  members: Array<{
    accountId: string;
    membershipId: string;
    displayName: string;
    role: string;
    active: boolean;
  }>;
  grants: DesktopMeshGrant[];
  workspaces: Array<{
    id: string;
    name: string;
    slug: string;
    role: string;
    originKind: 'local' | 'own-remote' | 'shared-with-me';
    hostDeviceId: string;
    hostDeviceName: string;
    cliOnline: boolean;
    replicaAvailable: boolean;
  }>;
  activePairing: DesktopMeshActivePairing | null;
  lastError: string | null;
}

export interface LodyNestDesktopBridge {
  readonly preferredSystemLanguages?: readonly string[];
  getState(): Promise<DesktopConnectionState>;
  connectBootstrap(input: { uri: string; name?: string }): Promise<DesktopServerProfileSummary>;
  switchMode(target: { mode: 'local' } | { mode: 'cloud'; profileId: string }): Promise<void>;
  removeProfile(profileId: string): Promise<{ removed: boolean }>;
  openConnectServer?: () => Promise<void>;
  pickDirectory?: (input?: {
    defaultPath?: string;
    title?: string;
  }) => Promise<{ canceled: true } | { canceled: false; path: string }>;
  getMigrationInfo?: () => Promise<DesktopMigrationInfo>;
  chooseMigrationDirectory?: () => Promise<
    { canceled: true } | { canceled: false; installation: DesktopMigrationInstallation }
  >;
  planDataMigration?: (input: {
    sourceDir: string;
    targetDir: string;
    sourceWorkspaceId?: string;
    targetWorkspaceId?: string;
    includeFiles?: boolean;
  }) => Promise<DesktopMigrationPlan>;
  executeDataMigration?: (input: {
    sourceDir: string;
    targetDir: string;
    sourceWorkspaceId?: string;
    targetWorkspaceId?: string;
    includeFiles?: boolean;
    resolutions?: Record<string, DesktopConflictResolution>;
    defaultConflictResolution?: DesktopConflictResolution;
  }) => Promise<
    { status: 'restarting' } | { status: 'done'; result: DesktopMigrationResult }
  >;
  clearLastMigrationResult?: () => Promise<{ cleared: boolean }>;
  getHostState?: () => Promise<DesktopHostStateSnapshot>;
  startHost?: (input?: DesktopStartHostInput) => Promise<DesktopHostStateSnapshot>;
  stopHost?: () => Promise<DesktopHostStateSnapshot>;
  createHostInvite?: (input?: { maxUses?: number; ttlHours?: number }) => Promise<DesktopHostInvite>;
  refreshHostNetwork?: () => Promise<DesktopHostStateSnapshot>;
  connectSelfToHost?: () => Promise<{ profileId: string; origin: string }>;
  onHostStateChange?: (listener: (snapshot: DesktopHostStateSnapshot) => void) => () => void;
  getMeshState?: () => Promise<DesktopMeshStateSnapshot>;
  createMeshNetwork?: (input: {
    mode: 'personal' | 'team';
    networkName?: string;
    port?: number;
    ownerDisplayName?: string;
    ownerEmail?: string;
    ownerPassword?: string;
    deviceName?: string;
  }) => Promise<DesktopMeshStateSnapshot>;
  startMesh?: () => Promise<DesktopMeshStateSnapshot>;
  stopMesh?: () => Promise<DesktopMeshStateSnapshot>;
  upgradeMeshToTeam?: (input: {
    ownerEmail: string;
    ownerPassword: string;
    ownerDisplayName?: string;
  }) => Promise<DesktopMeshStateSnapshot>;
  startMeshPairing?: (input?: {
    withLanShortCode?: boolean;
    ttlMs?: number;
  }) => Promise<DesktopMeshActivePairing>;
  approveMeshPairing?: () => Promise<{ approvedDeviceId: string; deviceName: string }>;
  joinMeshWithCode?: (input: {
    code: string;
    deviceName?: string;
    deviceClass?: 'personal' | 'headless-host';
    origin?: string;
    pairSessionId?: string;
    email?: string;
    displayName?: string;
    password?: string;
  }) => Promise<Record<string, unknown>>;
  createMeshTeamInvite?: (input: {
    role?: 'admin' | 'member';
    maxUses?: number;
    ttlHours?: number;
    approvalMode?: 'signed-offer' | 'explicit';
    targetEmail?: string;
    note?: string;
  }) => Promise<{ inviteId: string; inviteUri: string; expiresAt: number }>;
  upsertMeshGrant?: (input: {
    granteeAccountId: string;
    scope: DesktopMeshGrantScope;
    capabilities: DesktopMeshGrantCapabilities;
    transportPolicy?: 'direct-or-relay' | 'relay-only';
  }) => Promise<DesktopMeshGrant>;
  revokeMeshGrant?: (grantId: string) => Promise<DesktopMeshGrant>;
  blockMeshPeer?: (deviceId: string, reason?: string) => Promise<DesktopMeshStateSnapshot>;
  unblockMeshPeer?: (deviceId: string) => Promise<DesktopMeshStateSnapshot>;
  refreshMeshWorkspaces?: () => Promise<DesktopMeshStateSnapshot['workspaces']>;
  onMeshStateChange?: (listener: (snapshot: DesktopMeshStateSnapshot) => void) => () => void;
}

declare global {
  interface Window {
    __LODYNEST_DESKTOP__?: LodyNestDesktopBridge;
  }
}

export function getDesktopBridge(): LodyNestDesktopBridge | null {
  if (typeof window === 'undefined') return null;
  return window.__LODYNEST_DESKTOP__ ?? null;
}
