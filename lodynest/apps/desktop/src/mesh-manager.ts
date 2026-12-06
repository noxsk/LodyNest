import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  classifyMeshJoinInput,
  formatShortDeviceFingerprint,
  MESH_DEFAULT_PORT,
  type MeshGrant,
  type MeshGrantCapabilities,
  type MeshGrantScope,
  type MeshNetworkMode,
  type MeshTransportPolicy,
} from '../../../packages/mesh-core/src/index.ts';
import {
  LodyNestMeshNode,
  resolveDefaultMeshDataDir,
  UpstreamLocalCliIpcAdapter,
  type LoopbackWorkspaceEntry,
  type MeshConnectionAddressConfig,
  type MeshInProcessClientHandle,
  type MeshNodeSnapshot,
  type MeshWebAdminSnapshot,
  type MeshWebBridge,
  type WebAuthMode,
} from '../../../packages/mesh-daemon/src/index.ts';
import {
  DEFAULT_MESH_CONNECTION_ADDRESSES,
  normalizePersistedConnectionAddressConfig,
  resolveMeshConnectionPlan,
  validateMeshConnectionAddressConfig,
} from '../../../packages/mesh-transport/src/index.ts';

export interface DesktopMeshPreferences {
  version: 1;
  enabled: boolean;
  port: number;
  deviceName?: string;
  connectionAddresses: MeshConnectionAddressConfig;
}

export interface DesktopMeshDeviceSummary {
  deviceId: string;
  fingerprint: string;
  accountId: string;
  deviceName: string;
  deviceClass: string;
  generation: string;
  active: boolean;
  locallyBlocked: boolean;
}

export interface DesktopMeshMemberSummary {
  accountId: string;
  membershipId: string;
  displayName: string;
  role: string;
  active: boolean;
}

export interface DesktopMeshPublicActivePairing {
  pairUri: string;
  lookupId: string;
  lanShortCode?: string;
  pairSessionId?: string;
  expiresAt: number;
}

interface InternalActivePairing extends DesktopMeshPublicActivePairing {
  pairSecret: string;
}

export interface DesktopMeshWebSnapshot extends MeshWebAdminSnapshot {
  urls: string[];
  bootstrapUrl: string | null;
  listenPort: number | null;
  caFingerprint: string | null;
}

export interface DesktopMeshStateSnapshot extends MeshNodeSnapshot {
  preferences: DesktopMeshPreferences;
  devices: DesktopMeshDeviceSummary[];
  members: DesktopMeshMemberSummary[];
  grants: MeshGrant[];
  workspaces: LoopbackWorkspaceEntry[];
  activePairing: DesktopMeshPublicActivePairing | null;
  web: DesktopMeshWebSnapshot;
  lastError: string | null;
}

export function resolveDesktopMeshPrefsPath(dataDir?: string): string {
  return path.join(resolveDefaultMeshDataDir(dataDir), 'desktop-mesh.json');
}

export function readDesktopMeshPreferences(dataDir?: string): DesktopMeshPreferences {
  const filePath = resolveDesktopMeshPrefsPath(dataDir);
  const defaults: DesktopMeshPreferences = {
    version: 1,
    enabled: false,
    port: MESH_DEFAULT_PORT,
    connectionAddresses: { ...DEFAULT_MESH_CONNECTION_ADDRESSES },
  };
  if (!fs.existsSync(filePath)) return defaults;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<DesktopMeshPreferences>;
    const port =
      typeof parsed.port === 'number' &&
      Number.isInteger(parsed.port) &&
      parsed.port >= 1 &&
      parsed.port <= 65535
        ? parsed.port
        : MESH_DEFAULT_PORT;
    const connectionAddresses = normalizePersistedConnectionAddressConfig(
      parsed.connectionAddresses,
      port
    );
    return {
      version: 1,
      enabled: parsed.enabled === true,
      port,
      ...(typeof parsed.deviceName === 'string' && parsed.deviceName.trim()
        ? { deviceName: parsed.deviceName.trim() }
        : {}),
      connectionAddresses,
    };
  } catch {
    return defaults;
  }
}

export function writeDesktopMeshPreferences(
  prefs: Omit<DesktopMeshPreferences, 'connectionAddresses'> & {
    connectionAddresses?: Partial<MeshConnectionAddressConfig>;
  },
  dataDir?: string
): DesktopMeshPreferences {
  const normalized: DesktopMeshPreferences = {
    ...prefs,
    connectionAddresses: normalizePersistedConnectionAddressConfig(
      prefs.connectionAddresses,
      prefs.port || MESH_DEFAULT_PORT
    ),
  };
  const filePath = resolveDesktopMeshPrefsPath(dataDir);
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  fs.writeFileSync(filePath, `${JSON.stringify(normalized, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
  return normalized;
}

export interface DesktopMeshManagerOptions {
  dataDir?: string;
  localLodyDataDir: string;
  resolveWebDistDir?: () => string | undefined;
  onStateChange?: (snapshot: DesktopMeshStateSnapshot) => void;
  onLog?: (level: 'info' | 'warn' | 'error', message: string) => void;
}

/**
 * Electron Main-process controller for LodyNest Mesh Network.
 * Runs in-place alongside the active Local Mode CLI (`localLodyDataDir`) with
 * zero Profile switching, zero Electron relaunch, and zero local data migration.
 */
export class DesktopMeshManager {
  private readonly dataDir: string;
  private readonly localAdapter: UpstreamLocalCliIpcAdapter;
  private readonly node: LodyNestMeshNode;
  private readonly onStateChange?: (snapshot: DesktopMeshStateSnapshot) => void;
  private readonly onLog?: (level: 'info' | 'warn' | 'error', message: string) => void;
  private activePairing: InternalActivePairing | null = null;
  private pendingJoinTimer: ReturnType<typeof setInterval> | null = null;
  private cachedWorkspaces: LoopbackWorkspaceEntry[] = [];
  private lastError: string | null = null;
  private remoteIpcClient: MeshInProcessClientHandle | null = null;
  private remoteIpcBridge: MeshWebBridge | null = null;
  private remoteIpcPushListeners = new Set<(channel: string, payload: unknown) => void>();

  constructor(options: DesktopMeshManagerOptions) {
    this.dataDir = resolveDefaultMeshDataDir(options.dataDir);
    this.onStateChange = options.onStateChange;
    this.onLog = options.onLog;
    this.localAdapter = new UpstreamLocalCliIpcAdapter({ localDataDir: options.localLodyDataDir });
    this.node = new LodyNestMeshNode({
      dataDir: this.dataDir,
      localHostAdapter: this.localAdapter,
      deviceName: readDesktopMeshPreferences(this.dataDir).deviceName ?? os.hostname(),
      webDistDir: options.resolveWebDistDir?.(),
    });
  }

  private clearPendingJoinPoller(): void {
    if (this.pendingJoinTimer) {
      clearInterval(this.pendingJoinTimer);
      this.pendingJoinTimer = null;
    }
  }

  private toPublicActivePairing(
    pairing: InternalActivePairing | null
  ): DesktopMeshPublicActivePairing | null {
    if (!pairing || Date.now() >= pairing.expiresAt) return null;
    return {
      pairUri: pairing.pairUri,
      lookupId: pairing.lookupId,
      ...(pairing.lanShortCode ? { lanShortCode: pairing.lanShortCode } : {}),
      ...(pairing.pairSessionId ? { pairSessionId: pairing.pairSessionId } : {}),
      expiresAt: pairing.expiresAt,
    };
  }

  getPreferences(): DesktopMeshPreferences {
    return readDesktopMeshPreferences(this.dataDir);
  }

  private emit(): void {
    try {
      this.onStateChange?.(this.getSnapshot());
    } catch {
      // Never allow UI listeners to break Mesh lifecycle
    }
  }

  getSnapshot(): DesktopMeshStateSnapshot {
    const base = this.node.getSnapshot();
    const state = this.node.verifiedState;
    const blocked = this.node.sqliteStore.getLocallyBlockedPeers();

    const devices: DesktopMeshDeviceSummary[] = state
      ? [...state.devices.values()].map((d) => ({
          deviceId: d.deviceId,
          fingerprint: formatShortDeviceFingerprint(d.deviceId),
          accountId: d.accountId,
          deviceName: d.deviceName,
          deviceClass: d.deviceClass,
          generation: d.generation,
          active: d.active,
          locallyBlocked: blocked.has(d.deviceId),
        }))
      : [];

    const members: DesktopMeshMemberSummary[] = state
      ? [...state.accounts.values()].map((a) => ({
          accountId: a.accountId,
          membershipId: a.membershipId,
          displayName: a.displayName,
          role: a.role,
          active: a.active,
        }))
      : [];

    const grants = state ? [...state.grants.values()] : [];
    const prefs = this.getPreferences();

    let effectiveConnectionAddresses = base.connectionAddresses;
    let effectiveResolvedEndpoints = base.resolvedEndpoints;
    if (!base.initialized) {
      effectiveConnectionAddresses = prefs.connectionAddresses;
      const plan = resolveMeshConnectionPlan({
        config: prefs.connectionAddresses,
        listenPort: prefs.port,
        listenHost: '0.0.0.0',
        discoveredLanIpv4s: base.detectedLanIpv4s,
      });
      effectiveResolvedEndpoints = plan.endpoints;
    }

    return {
      ...base,
      connectionAddresses: effectiveConnectionAddresses,
      resolvedEndpoints: effectiveResolvedEndpoints,
      preferences: prefs,
      devices,
      members,
      grants,
      workspaces: this.cachedWorkspaces,
      activePairing: this.toPublicActivePairing(this.activePairing),
      web: this.node.getWebAdminSnapshot(),
      lastError: this.lastError,
    };
  }

  async refreshWorkspaces(): Promise<LoopbackWorkspaceEntry[]> {
    try {
      this.cachedWorkspaces = await this.node.listUnifiedWorkspaces();
    } catch {
      // Keep last known list if peers are offline
    }
    this.emit();
    return this.cachedWorkspaces;
  }

  async createNetwork(input: {
    mode: MeshNetworkMode;
    networkName?: string;
    port?: number;
    ownerDisplayName?: string;
    ownerEmail?: string;
    ownerPassword?: string;
    deviceName?: string;
    connectionAddresses?: Partial<MeshConnectionAddressConfig>;
  }): Promise<DesktopMeshStateSnapshot> {
    this.lastError = null;
    try {
      const prefs = this.getPreferences();
      const port = input.port ?? prefs.port ?? MESH_DEFAULT_PORT;
      const connectionAddresses = input.connectionAddresses ?? prefs.connectionAddresses;
      await this.node.createNetwork({
        mode: input.mode,
        networkName: input.networkName,
        port,
        listenHost: '0.0.0.0',
        allowPortFallback: input.mode === 'personal',
        ownerDisplayName: input.ownerDisplayName,
        ownerEmail: input.ownerEmail,
        ownerPassword: input.ownerPassword,
        deviceName: input.deviceName,
        connectionAddresses,
      });
      const nodeSnap = this.node.getSnapshot();
      writeDesktopMeshPreferences(
        {
          version: 1,
          enabled: true,
          port: nodeSnap.listenPort ?? port,
          deviceName: input.deviceName ?? prefs.deviceName,
          connectionAddresses: nodeSnap.connectionAddresses,
        },
        this.dataDir
      );
      await this.refreshWorkspaces();
      return this.getSnapshot();
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      this.emit();
      throw err;
    }
  }

  async updateConnectionAddresses(
    input: Partial<MeshConnectionAddressConfig>
  ): Promise<DesktopMeshStateSnapshot> {
    this.lastError = null;
    try {
      const prefs = this.getPreferences();
      if (this.node.getSnapshot().initialized) {
        const updated = await this.node.updateConnectionAddresses(input);
        writeDesktopMeshPreferences(
          {
            ...prefs,
            connectionAddresses: updated.connectionAddresses,
          },
          this.dataDir
        );
        if (updated.running) {
          await this.refreshWorkspaces();
        } else {
          this.emit();
        }
        return this.getSnapshot();
      }
      const validated = validateMeshConnectionAddressConfig(input, prefs.port);
      writeDesktopMeshPreferences(
        {
          ...prefs,
          connectionAddresses: validated,
        },
        this.dataDir
      );
      this.emit();
      return this.getSnapshot();
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      this.emit();
      throw err;
    }
  }

  async start(): Promise<DesktopMeshStateSnapshot> {
    this.lastError = null;
    try {
      if (!this.node.getSnapshot().initialized) {
        return await this.createNetwork({ mode: 'personal', port: this.getPreferences().port });
      }
      await this.node.start({ listenHost: '0.0.0.0' });
      writeDesktopMeshPreferences({ ...this.getPreferences(), enabled: true }, this.dataDir);
      await this.refreshWorkspaces();
      return this.getSnapshot();
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      this.emit();
      throw err;
    }
  }

  async stop(options?: { persistDisabled?: boolean }): Promise<DesktopMeshStateSnapshot> {
    this.activePairing = null;
    this.clearPendingJoinPoller();
    this.remoteIpcClient?.dispose();
    this.remoteIpcClient = null;
    this.remoteIpcBridge = null;
    await this.node.stop();
    if (options?.persistDisabled) {
      writeDesktopMeshPreferences({ ...this.getPreferences(), enabled: false }, this.dataDir);
    }
    this.emit();
    return this.getSnapshot();
  }

  async close(): Promise<void> {
    this.clearPendingJoinPoller();
    await this.stop().catch(() => {});
    this.node.close();
  }

  async upgradeToTeam(input: {
    ownerEmail: string;
    ownerPassword: string;
    ownerDisplayName?: string;
  }): Promise<DesktopMeshStateSnapshot> {
    this.lastError = null;
    await this.node.upgradeToTeamMode(input);
    this.emit();
    return this.getSnapshot();
  }

  async startPairing(input?: {
    withLanShortCode?: boolean;
    ttlMs?: number;
  }): Promise<DesktopMeshPublicActivePairing> {
    this.lastError = null;
    const res = await this.node.startPersonalPairing({
      ttlMs: input?.ttlMs ?? 5 * 60 * 1000,
      withLanShortCode: input?.withLanShortCode ?? true,
      enableMdns: true,
    });
    this.activePairing = res;
    writeDesktopMeshPreferences({ ...this.getPreferences(), enabled: true }, this.dataDir);
    this.emit();
    return this.toPublicActivePairing(res)!;
  }

  async approveActivePairing(): Promise<{ approvedDeviceId: string; deviceName: string }> {
    if (!this.activePairing) {
      throw new Error('No active pairing session');
    }
    const res = await this.node.approvePersonalPairingRequest({
      lookupId: this.activePairing.lookupId,
      pairSecret: this.activePairing.pairSecret,
      pairSessionId: this.activePairing.pairSessionId,
    });
    this.activePairing = null;
    await this.refreshWorkspaces();
    return { approvedDeviceId: res.approvedDeviceId, deviceName: res.deviceName };
  }

  private startBackgroundApprovalPoller(
    deadlineMs: number,
    pollOnce: () => Promise<boolean>
  ): void {
    this.clearPendingJoinPoller();
    let inFlight = false;
    this.pendingJoinTimer = setInterval(() => {
      if (inFlight) return;
      if (Date.now() >= deadlineMs) {
        this.clearPendingJoinPoller();
        return;
      }
      inFlight = true;
      void pollOnce()
        .then(async (completed) => {
          if (completed) {
            this.clearPendingJoinPoller();
            writeDesktopMeshPreferences({ ...this.getPreferences(), enabled: true }, this.dataDir);
            await this.refreshWorkspaces();
          }
        })
        .catch((err) => {
          this.onLog?.(
            'warn',
            `[lodynest-mesh] Background pairing poll failed: ${err instanceof Error ? err.message : String(err)}`
          );
        })
        .finally(() => {
          inFlight = false;
        });
    }, 2_000);
    this.pendingJoinTimer.unref();
  }

  async joinWithCode(input: {
    code: string;
    deviceName?: string;
    deviceClass?: 'personal' | 'headless-host';
    origin?: string;
    pairSessionId?: string;
    email?: string;
    displayName?: string;
    password?: string;
  }): Promise<Record<string, unknown>> {
    this.lastError = null;
    const classified = classifyMeshJoinInput(input.code);
    if (classified.kind === 'team-invite-uri') {
      if (!input.email || !input.password) {
        throw new Error('Team invite requires email and password');
      }
      const res = await this.node.joinTeamWithInvite({
        inviteUri: input.code,
        email: input.email,
        displayName: input.displayName || input.email.split('@')[0] || 'Member',
        password: input.password,
        deviceName: input.deviceName,
        deviceClass: input.deviceClass,
      });
      if (res.status === 'admitted') {
        writeDesktopMeshPreferences({ ...this.getPreferences(), enabled: true }, this.dataDir);
        await this.refreshWorkspaces();
      }
      return res as unknown as Record<string, unknown>;
    }
    if (classified.kind === 'personal-pair-uri') {
      const pending = await this.node.submitPersonalPairingRequest({
        pairUri: input.code,
        deviceName: input.deviceName,
        deviceClass: input.deviceClass,
      });
      this.startBackgroundApprovalPoller(Date.now() + 5 * 60 * 1000, async () => {
        try {
          await this.node.finalizePersonalPairingJoin({ pending });
          return true;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (msg.includes('not ready')) return false;
          throw err;
        }
      });
      return {
        status: 'awaiting_owner_approval',
        lookupId: pending.lookupId,
        deviceId: pending.pendingSecret.deviceId,
        fingerprint: formatShortDeviceFingerprint(pending.pendingSecret.deviceId),
      };
    }
    if (classified.kind === 'lan-short-code') {
      let origin = input.origin?.trim();
      let pairSessionId = input.pairSessionId?.trim();
      if (!origin || !pairSessionId) {
        const discovered = await this.node.discoverLanPairingPeers(2_500);
        const target = discovered[0];
        if (!target) {
          throw new Error(
            'No nearby Mesh pairing peer found via mDNS. Ensure both devices are on the same LAN and the pairing modal is open, or paste the full lodynest://pair/v1 link instead.'
          );
        }
        origin = `https://${target.host}:${target.port}`;
        pairSessionId = target.pairSessionId;
      }
      const deviceName = input.deviceName?.trim() || this.getPreferences().deviceName || os.hostname();
      const deviceClass = input.deviceClass ?? 'personal';
      const joined = await this.node.joinWithLanShortCode({
        origin,
        pairSessionId,
        shortCode: input.code,
        deviceName,
        deviceClass,
      });
      this.startBackgroundApprovalPoller(Date.now() + 3 * 60 * 1000, async () => {
        const res = await this.node.finalizeLanShortCodeJoin({
          origin: origin!,
          pairSessionId: pairSessionId!,
          sharedKey: joined.sharedKey,
          tlsCertSha256Hex: joined.tlsCertSha256Hex,
          pendingSecret: joined.pendingSecret,
          deviceName,
          deviceClass,
        });
        return res.status === 'approved';
      });
      return {
        status: 'awaiting_owner_approval',
        pairSessionId,
        deviceId: joined.pendingSecret.deviceId,
        fingerprint: formatShortDeviceFingerprint(joined.pendingSecret.deviceId),
      };
    }
    if (classified.kind === 'legacy-bootstrap-uri') {
      throw new Error(
        'This is a legacy Classic Server URI (lodynest://v1) and is not supported by Mesh Network. Paste a Mesh pairing link (lodynest://pair/v1), team invite (lodynest://invite/v1), or 8-character LAN code instead.'
      );
    }
    throw new Error(
      `Unsupported quick-join input kind: ${(classified as { kind: string }).kind}`
    );
  }

  async createTeamInvite(input: {
    role?: 'admin' | 'member';
    maxUses?: number;
    ttlHours?: number;
    approvalMode?: 'signed-offer' | 'explicit';
    targetEmail?: string;
    note?: string;
  }): Promise<{ inviteId: string; inviteUri: string; expiresAt: number }> {
    const res = await this.node.createTeamInvite(input);
    this.emit();
    return res;
  }

  async upsertGrant(input: {
    granteeAccountId: string;
    scope: MeshGrantScope;
    capabilities: MeshGrantCapabilities;
    transportPolicy?: MeshTransportPolicy;
  }): Promise<MeshGrant> {
    let scope = input.scope;
    if (
      scope.kind === 'workspace' &&
      scope.sessionIdsSnapshot.length === 0 &&
      !scope.includeFutureSessions
    ) {
      try {
        const sessions = await this.localAdapter.listSessions(scope.workspaceId);
        scope = {
          ...scope,
          sessionIdsSnapshot: sessions.map((s) => s.sessionId),
        };
      } catch {
        // Keep empty snapshot if local CLI is offline
      }
    }
    const g = await this.node.upsertGrant({ ...input, scope });
    this.emit();
    return g;
  }

  async revokeGrant(grantId: string): Promise<MeshGrant> {
    const g = await this.node.revokeGrant(grantId);
    this.emit();
    return g;
  }

  async blockPeer(deviceId: string, reason?: string): Promise<DesktopMeshStateSnapshot> {
    this.node.blockPeerLocally(deviceId, reason);
    this.emit();
    return this.getSnapshot();
  }

  async unblockPeer(deviceId: string): Promise<DesktopMeshStateSnapshot> {
    this.node.unblockPeerLocally(deviceId);
    this.emit();
    return this.getSnapshot();
  }

  // --- LodyNest Web Admin Controls (Default-Closed, Password + Passkey + HTTPS) ---

  async enableWeb(input?: {
    password?: string;
    passkeyOnly?: boolean;
    rpId?: string;
    rpName?: string;
  }): Promise<{
    snapshot: DesktopMeshStateSnapshot;
    enrollUrl?: string;
    enrollTokenExpiresAt?: number;
  }> {
    this.lastError = null;
    const res = await this.node.enableWeb(input);
    this.emit();
    return {
      snapshot: this.getSnapshot(),
      ...(res.enrollUrl ? { enrollUrl: res.enrollUrl, enrollTokenExpiresAt: res.enrollTokenExpiresAt } : {}),
    };
  }

  async disableWeb(): Promise<DesktopMeshStateSnapshot> {
    this.lastError = null;
    this.node.disableWeb();
    this.emit();
    return this.getSnapshot();
  }

  async setWebPassword(password: string): Promise<DesktopMeshStateSnapshot> {
    this.lastError = null;
    this.node.setWebPassword(password);
    this.emit();
    return this.getSnapshot();
  }

  async setWebAuthMode(
    mode: WebAuthMode,
    options?: { newPassword?: string }
  ): Promise<DesktopMeshStateSnapshot> {
    this.lastError = null;
    this.node.setWebAuthMode(mode, options);
    this.emit();
    return this.getSnapshot();
  }

  async setWebPasskeyRpConfig(input: {
    rpId?: string | null;
    rpName?: string | null;
  }): Promise<DesktopMeshStateSnapshot> {
    this.lastError = null;
    this.node.setWebPasskeyRpConfig(input);
    this.emit();
    return this.getSnapshot();
  }

  async createWebPasskeyEnrollLink(input?: {
    rpId?: string | null;
    label?: string | null;
    activatePasskeyOnly?: boolean;
    ttlMs?: number;
  }): Promise<{
    enrollUrl: string;
    expiresAt: number;
    rpId: string | null;
    snapshot: DesktopMeshStateSnapshot;
  }> {
    this.lastError = null;
    const res = this.node.createWebPasskeyEnrollLink(input);
    this.emit();
    return {
      enrollUrl: res.enrollUrl,
      expiresAt: res.expiresAt,
      rpId: res.rpId,
      snapshot: this.getSnapshot(),
    };
  }

  async revokeWebPasskey(credentialId: string): Promise<DesktopMeshStateSnapshot> {
    this.lastError = null;
    this.node.revokeWebPasskey(credentialId);
    this.emit();
    return this.getSnapshot();
  }

  async revokeWebSession(sessionId: string): Promise<DesktopMeshStateSnapshot> {
    this.lastError = null;
    this.node.revokeWebSession(sessionId);
    this.emit();
    return this.getSnapshot();
  }

  async revokeAllWebSessions(): Promise<{
    revokedCount: number;
    snapshot: DesktopMeshStateSnapshot;
  }> {
    this.lastError = null;
    const res = this.node.revokeAllWebSessions();
    this.emit();
    return { revokedCount: res.revokedCount, snapshot: this.getSnapshot() };
  }

  async setWebCustomTlsCert(input: {
    certPath: string | null;
    keyPath: string | null;
  }): Promise<DesktopMeshStateSnapshot> {
    this.lastError = null;
    this.node.setWebCustomTlsCert(input);
    this.emit();
    return this.getSnapshot();
  }

  async resetWebAuth(options?: {
    newPassword?: string;
    keepEnabled?: boolean;
  }): Promise<DesktopMeshStateSnapshot> {
    this.lastError = null;
    this.node.resetWebAuth(options);
    this.emit();
    return this.getSnapshot();
  }

  // --- Desktop Renderer Unified Remote Mesh Data Plane v7 & RPC Bridge ---

  private ensureRemoteIpcClient(): MeshInProcessClientHandle {
    const bridge = this.node.webBridgeServer;
    if (!bridge) {
      this.remoteIpcClient?.dispose();
      this.remoteIpcClient = null;
      this.remoteIpcBridge = null;
      throw new Error('Mesh node is not running');
    }
    if (this.remoteIpcClient && this.remoteIpcBridge === bridge) {
      return this.remoteIpcClient;
    }
    this.remoteIpcClient?.dispose();
    this.remoteIpcBridge = bridge;
    this.remoteIpcClient = bridge.attachInProcessClient((channel, payload) => {
      for (const listener of this.remoteIpcPushListeners) {
        try {
          listener(channel, payload);
        } catch {
          // Ignore listener errors
        }
      }
    });
    return this.remoteIpcClient;
  }

  onRemoteIpcPush(listener: (channel: string, payload: unknown) => void): () => void {
    this.remoteIpcPushListeners.add(listener);
    return () => {
      this.remoteIpcPushListeners.delete(listener);
    };
  }

  async invokeRemoteMeshIpc(channel: string, args: unknown[] = []): Promise<unknown> {
    return await this.ensureRemoteIpcClient().invoke(channel, args);
  }

  async sendRemoteMeshIpc(channel: string, payload: unknown): Promise<void> {
    await this.ensureRemoteIpcClient().send(channel, payload);
  }
}
