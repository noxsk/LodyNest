import crypto from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import type tls from 'node:tls';
import {
  computeDeviceId,
  computeSessionResourceId,
  createDevicePossessionProof,
  createHighWaterMark,
  createSignedInviteOffer,
  createSpake2Peer,
  decodePersonalPairingUri,
  decodeTeamInviteUri,
  derivePairingKeys,
  encodePersonalPairingUri,
  encodeTeamInviteUri,
  formatShortDeviceFingerprint,
  generateDeviceKeyBundle,
  generateLanShortCode,
  generatePairSecret,
  generateSessionReplicaKey,
  hashAccountPassword,
  listAuthorizedGrantsForAccount,
  MESH_DEFAULT_PORT,
  MeshOpTag,
  openAead,
  openPairingMessage,
  openReplicaAttachment,
  openReplicaHistoryChunk,
  openReplicaMetaCard,
  reconcileRecoveryLog,
  resolveAuthorizedReplicaRecipientDevices,
  rotateSessionReplicaKey,
  sealPairingMessage,
  sealReplicaAttachment,
  sealReplicaHistoryChunk,
  sealReplicaMetaCard,
  signControlRecord,
  unwrapSessionKeyEnvelope,
  verifyControlLog,
  verifyDevicePossessionProof,
  verifyPrimaryFreshnessLease,
  wrapSessionKeyForDevice,
  type AeadBox,
  type DevicePublicKeyBundle,
  type DeviceSecretKeyBundle,
  type DualClockSample,
  type EncryptedAttachmentPayload,
  type EncryptedReplicaRecord,
  type HostLocalPolicy,
  type MeshDeviceClass,
  type MeshGrant,
  type MeshGrantCapabilities,
  type MeshGrantScope,
  type MeshNetworkMode,
  type MeshTransportPolicy,
  type PrimaryFreshnessLease,
  type SessionReplicaMetaCard,
  type SignedControlRecord,
  type VerifiedFreshnessAnchor,
  type VerifiedMeshState,
  type WrappedSessionKeyEnvelope,
} from '../../mesh-core/src/index.ts';
import {
  DEFAULT_MESH_CONNECTION_ADDRESSES,
  detectLocalInterfaceHints,
  MeshPeerRouter,
  MeshRelayClient,
  normalizePersistedConnectionAddressConfig,
  resolveMeshConnectionPlan,
  startEphemeralLanPairingAdvertiser,
  startEphemeralLanPairingBrowser,
  validateMeshConnectionAddressConfig,
  type EphemeralMdnsHandle,
  type LanPairingAdvertisement,
  type MeshConnectionAddressConfig,
  type MeshFrameLink,
  type PeerEndpointCandidate,
  type ResolvedMeshConnectionEndpoint,
  type ResolvedMeshConnectionPlan,
} from '../../mesh-transport/src/index.ts';
import { computeCertSpkiFingerprint } from '../../pki/src/index.ts';
import { discoverLocalNetworkEndpoints } from '../../server/src/network.ts';
import {
  buildDeviceHttpAuthHeaders,
  computeLanStatusToken,
  MeshCenterServer,
  type CenterServerRole,
} from './center-server.ts';
import {
  MESH_DATA_PLANE_FRAME_TOPIC,
  MeshHostCliSidecar,
  type LocalCliHostAdapter,
  type LocalSessionMessage,
} from './local-cli-bridge.ts';
import {
  MeshLoopbackAdapter,
  type LoopbackWorkspaceEntry,
} from './loopback-adapter.ts';
import { MeshSqliteStore, type WebAuthMode } from './storage.ts';
import {
  MeshWebAuthService,
  type MeshWebAdminSnapshot,
} from './web-auth.ts';
import {
  encodeLogicalMeshWorkspaceId,
  MeshWebBridge,
  type MeshUnifiedIpcController,
  type OfflineReplicaSessionView,
  type UnifiedWorkspaceRoute,
} from './web-bridge.ts';

export interface PersistedMeshNodeConfig {
  version: 1;
  networkId: string;
  networkMode: MeshNetworkMode;
  accountId: string;
  membershipId: string;
  deviceName: string;
  deviceClass: MeshDeviceClass;
  deviceSecret: DeviceSecretKeyBundle;
  centerSecret?: DeviceSecretKeyBundle;
  centerRole?: CenterServerRole;
  centerEndpoints: string[];
  centerCaCertPem?: string;
  centerCaPin?: string;
  listenInbound: boolean;
  listenPort: number;
  allowRemoteTerminal: boolean;
  allowRemoteFiles: boolean;
  /** Per-device connection address & inbound scope policy (default: LAN-only). */
  connectionAddresses?: MeshConnectionAddressConfig;
}

export interface MeshNodeSnapshot {
  running: boolean;
  initialized: boolean;
  networkId: string | null;
  networkName: string | null;
  networkMode: MeshNetworkMode | null;
  accountId: string | null;
  deviceId: string | null;
  deviceFingerprint: string | null;
  deviceName: string;
  deviceClass: MeshDeviceClass;
  centerRole: CenterServerRole | null;
  listenPort: number | null;
  centerEndpoints: string[];
  connectionAddresses: MeshConnectionAddressConfig;
  resolvedEndpoints: ResolvedMeshConnectionEndpoint[];
  detectedLanIpv4s: string[];
  detectedTailscaleIpv4s: string[];
  caFingerprint: string | null;
  controlTerm: number;
  latestSeq: number;
  loopbackOrigin: string | null;
  loopbackToken: string | null;
  relayConnected: boolean;
  devicesCount: number;
  accountsCount: number;
  grantsCount: number;
  webEnabled: boolean;
  webAuthMode: WebAuthMode;
  webPasskeyCount: number;
  webActiveSessionCount: number;
  webPasskeyRpId: string | null;
  webUrls: string[];
}

export function resolveDefaultMeshDataDir(explicitDir?: string): string {
  const env = explicitDir?.trim() || process.env.LODYNEST_MESH_DATA_DIR?.trim();
  if (env) return path.resolve(env);
  const homeOverride = process.env.LODYNEST_HOME?.trim();
  if (homeOverride) return path.join(path.resolve(homeOverride), 'mesh');
  return path.join(os.homedir(), '.lodynest', 'mesh');
}

function timingSafeStrEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

function derToPem(raw: Buffer): string {
  return (
    '-----BEGIN CERTIFICATE-----\n' +
    raw.toString('base64').match(/.{1,64}/g)!.join('\n') +
    '\n-----END CERTIFICATE-----\n'
  );
}

function buildReachableOrigins(
  port: number,
  listenHost: string,
  connectionAddresses?: Partial<MeshConnectionAddressConfig> | null
): ResolvedMeshConnectionPlan {
  const discovered =
    listenHost === '127.0.0.1' || listenHost === '::1'
      ? { lanIpv4s: [] as string[] }
      : discoverLocalNetworkEndpoints({ port, detectTailscale: false });
  return resolveMeshConnectionPlan({
    config: connectionAddresses ?? DEFAULT_MESH_CONNECTION_ADDRESSES,
    listenPort: port,
    listenHost,
    discoveredLanIpv4s: discovered.lanIpv4s,
  });
}

/**
 * Performs an HTTPS JSON request whose TLS certificate (Root CA, SPKI pin, or
 * leaf SHA-256 pin) is strictly verified in `secureConnect` BEFORE any HTTP
 * header or credential body byte is ever written onto the wire.
 */
function pinnedHttpsJson<T = Record<string, unknown>>(input: {
  origin: string;
  pathname: string;
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: unknown;
  rawBody?: string;
  caCertPem?: string;
  expectedPinBase32?: string;
  expectedLeafSha256Hex?: string;
  /** Strictly ONLY for initial `/mesh/v1/info` cert discovery before SPAKE2 channel binding. */
  allowUnpinnedInfoDiscovery?: boolean;
  timeoutMs?: number;
}): Promise<{ status: number; body: T; leafCertPem?: string; caCertPem?: string; leafSha256Hex?: string }> {
  const parsed = new URL(input.origin);
  if (parsed.protocol !== 'https:') {
    return Promise.reject(new Error(`Refusing non-HTTPS Mesh origin: ${input.origin}`));
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  const port = parsed.port ? Number(parsed.port) : 443;
  const payload =
    input.rawBody !== undefined
      ? input.rawBody
      : input.body !== undefined
        ? JSON.stringify(input.body)
        : undefined;
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(payload !== undefined
      ? {
          'Content-Type': 'application/json',
          'Content-Length': String(Buffer.byteLength(payload)),
        }
      : {}),
    ...input.headers,
  };

  const useStrictCa = Boolean(input.caCertPem);
  const hasExplicitPin = Boolean(input.expectedPinBase32 || input.expectedLeafSha256Hex);
  if (!useStrictCa && !hasExplicitPin && !input.allowUnpinnedInfoDiscovery) {
    return Promise.reject(new Error('Refusing unpinned TLS connection without CA certificate or SPKI pin'));
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    let leafCertPem: string | undefined;
    let caCertPem: string | undefined;
    let leafSha256Hex: string | undefined;
    const timeoutMs = input.timeoutMs ?? 10_000;
    const isIp = /^[\d.]+$/.test(host) || host.includes(':');

    const fail = (err: Error) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        req.destroy(err);
        reject(err);
      }
    };

    const req = https.request(
      {
        host,
        port,
        path: input.pathname,
        method: input.method ?? (payload !== undefined ? 'POST' : 'GET'),
        headers,
        agent: false,
        ...(isIp ? {} : { servername: host }),
        ...(useStrictCa ? { ca: input.caCertPem } : {}),
        rejectUnauthorized: useStrictCa,
        minVersion: 'TLSv1.2',
        ...(!useStrictCa ? { checkServerIdentity: () => undefined } : {}),
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          const text = Buffer.concat(chunks).toString('utf8');
          let parsedBody: unknown = {};
          try {
            parsedBody = text ? JSON.parse(text) : {};
          } catch {
            parsedBody = { raw: text };
          }
          resolve({
            status: res.statusCode ?? 0,
            body: parsedBody as T,
            leafCertPem,
            caCertPem,
            leafSha256Hex,
          });
        });
      }
    );

    const timer = setTimeout(() => fail(new Error(`HTTPS timeout on ${input.pathname}`)), timeoutMs);
    timer.unref();

    req.on('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    });

    // Strictly verify TLS certificate & SPKI/leaf pin on `secureConnect` BEFORE writing any HTTP headers or body!
    req.on('socket', (sock: tls.TLSSocket) => {
      const verifyAndSend = () => {
        if (settled) return;
        const peerCert = typeof sock.getPeerCertificate === 'function' ? sock.getPeerCertificate(true) : null;
        if (!peerCert || !peerCert.raw || peerCert.raw.length === 0) {
          fail(new Error('TLS peer presented no certificate'));
          return;
        }
        leafCertPem = derToPem(peerCert.raw);
        leafSha256Hex = crypto.createHash('sha256').update(peerCert.raw).digest('hex');
        const issuerCert = peerCert.issuerCertificate?.raw ? peerCert.issuerCertificate : peerCert;
        caCertPem = derToPem(issuerCert.raw);

        if (input.expectedPinBase32) {
          const leafFp = computeCertSpkiFingerprint(leafCertPem).base32;
          const caFp = computeCertSpkiFingerprint(caCertPem).base32;
          if (
            !timingSafeStrEqual(leafFp, input.expectedPinBase32) &&
            !timingSafeStrEqual(caFp, input.expectedPinBase32)
          ) {
            fail(new Error('TLS SPKI pin mismatch'));
            return;
          }
        }
        if (input.expectedLeafSha256Hex) {
          if (!timingSafeStrEqual(leafSha256Hex, input.expectedLeafSha256Hex)) {
            fail(new Error('TLS leaf certificate SHA-256 pin mismatch'));
            return;
          }
        }

        if (payload !== undefined) req.write(payload);
        req.end();
      };

      if (sock.authorized !== undefined && sock.encrypted && !sock.connecting) {
        verifyAndSend();
      } else {
        sock.once('secureConnect', verifyAndSend);
      }
    });
  });
}

export interface LodyNestMeshNodeOptions {
  dataDir?: string;
  localHostAdapter: LocalCliHostAdapter;
  deviceName?: string;
  /** Optional deterministic clock override for adversarial tests. */
  getClock?: () => DualClockSample;
  /** Optional deterministic remote IP resolver for inbound scope integration tests. */
  resolveRemoteAddress?: (req: http.IncomingMessage) => string | undefined;
  webDistDir?: string;
}

/**
 * Unified LodyNest Mesh Node runtime controller.
 *
 * Works identically inside Desktop Electron Main Process and standalone CLI:
 * - Zero Profile switching & zero local workspace migration.
 * - Supports Personal Mode (lightweight embedded Center, port 8787) and
 *   Team Mode (mandatory Center Device, port 8787) plus seamless `personal -> team` upgrade.
 * - Orchestrates Pairing (128-bit URI + LAN mDNS/SPAKE2 short code), Multi-path P2P
 *   + WSS E2EE Relay, `K_session` Encrypted Replicas, Execution Journal, and Failover.
 */
export class LodyNestMeshNode {
  readonly dataDir: string;
  private readonly configPath: string;
  private readonly store: MeshSqliteStore;
  private readonly localHostAdapter: LocalCliHostAdapter;
  private readonly getClock: () => DualClockSample;
  private readonly resolveRemoteAddress?: (req: http.IncomingMessage) => string | undefined;
  private readonly bootId: string;
  private readonly webDistDir?: string;
  private readonly webAuth: MeshWebAuthService;

  private config: PersistedMeshNodeConfig | null = null;
  private state: VerifiedMeshState | null = null;
  private centerServer: MeshCenterServer | null = null;
  private relayClients: MeshRelayClient[] = [];
  private router: MeshPeerRouter | null = null;
  private hostSidecar: MeshHostCliSidecar | null = null;
  private webBridge: MeshWebBridge | null = null;
  private loopbackAdapter: MeshLoopbackAdapter | null = null;
  private freshnessAnchor: VerifiedFreshnessAnchor | null = null;
  private freshnessTimer: ReturnType<typeof setInterval> | null = null;
  private activeMdnsHandle: EphemeralMdnsHandle | null = null;
  private activeListenHost = '0.0.0.0';
  private lastWorkingCenterOrigin: string | null = null;
  private readonly pendingPairPath: string;
  private readonly hostMachineIdCache = new Map<string, string>();
  private running = false;

  constructor(options: LodyNestMeshNodeOptions) {
    this.dataDir = resolveDefaultMeshDataDir(options.dataDir);
    fs.mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    this.configPath = path.join(this.dataDir, 'mesh-node.json');
    this.pendingPairPath = path.join(this.dataDir, 'pending-pair.json');
    this.store = new MeshSqliteStore(path.join(this.dataDir, 'mesh.sqlite'));
    this.localHostAdapter = options.localHostAdapter;
    this.bootId = crypto.randomUUID();
    this.webDistDir = options.webDistDir;
    this.resolveRemoteAddress = options.resolveRemoteAddress;
    this.getClock =
      options.getClock ??
      (() => ({
        wallMs: Date.now(),
        monotonicMs: Number(process.hrtime.bigint() / 1_000_000n),
      }));

    this.webAuth = new MeshWebAuthService({
      store: this.store,
      getDeviceName: () => this.config?.deviceName ?? os.hostname(),
      getListeningPort: () => this.centerServer?.listeningPort ?? this.config?.listenPort ?? MESH_DEFAULT_PORT,
      getNowWallMs: () => this.getClock().wallMs,
      onSessionRevoked: (ids, reason) => this.webBridge?.disconnectSessions(ids, reason),
      onWebDisabled: () => this.webBridge?.closeAll(),
      onConfigChanged: () => {
        if (this.centerServer) {
          this.centerServer.reloadTlsContext();
        }
      },
    });

    this.loadPersistedConfig();
  }

  get sqliteStore(): MeshSqliteStore {
    return this.store;
  }

  get webAuthService(): MeshWebAuthService {
    return this.webAuth;
  }

  get webBridgeServer(): MeshWebBridge | null {
    return this.webBridge;
  }

  get verifiedState(): VerifiedMeshState | null {
    return this.state;
  }

  get center(): MeshCenterServer | null {
    return this.centerServer;
  }

  get peerRouter(): MeshPeerRouter | null {
    return this.router;
  }

  get nodeConfig(): PersistedMeshNodeConfig | null {
    return this.config;
  }

  private loadPersistedConfig(): void {
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(this.configPath);
    } catch {
      return;
    }
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new Error(`Refusing non-regular or symlink mesh config: ${this.configPath}`);
    }
    const parsed = JSON.parse(fs.readFileSync(this.configPath, 'utf8')) as PersistedMeshNodeConfig;
    this.config = parsed;
    const log = this.store.getControlLog();
    if (log.length > 0) {
      const hw = this.store.getHighWaterMark(parsed.networkId);
      // Do NOT swallow control-log rollback/fork errors: surface them instead of wiping identity!
      this.state = verifyControlLog(log, hw ?? undefined);
    }
  }

  private saveConfig(cfg: PersistedMeshNodeConfig): void {
    try {
      const existing = fs.lstatSync(this.configPath);
      if (existing.isSymbolicLink()) {
        throw new Error(`Refusing to overwrite symlink mesh config: ${this.configPath}`);
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    this.config = cfg;
    const tmpPath = `${this.configPath}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
    fs.writeFileSync(tmpPath, `${JSON.stringify(cfg, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    fs.renameSync(tmpPath, this.configPath);
    if (process.platform !== 'win32') {
      fs.chmodSync(this.configPath, 0o600);
    }
  }

  private savePendingPairState(pending: Record<string, unknown> | null): void {
    if (!pending) {
      try {
        fs.unlinkSync(this.pendingPairPath);
      } catch {
        // Ignore if absent
      }
      return;
    }
    const tmpPath = `${this.pendingPairPath}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
    fs.writeFileSync(tmpPath, `${JSON.stringify(pending, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    fs.renameSync(tmpPath, this.pendingPairPath);
    if (process.platform !== 'win32') {
      fs.chmodSync(this.pendingPairPath, 0o600);
    }
  }

  loadPendingPairState(): Awaited<ReturnType<LodyNestMeshNode['submitPersonalPairingRequest']>> | null {
    try {
      const stat = fs.lstatSync(this.pendingPairPath);
      if (!stat.isFile() || stat.isSymbolicLink()) return null;
      return JSON.parse(fs.readFileSync(this.pendingPairPath, 'utf8'));
    } catch {
      return null;
    }
  }

  getEffectiveConnectionAddresses(): MeshConnectionAddressConfig {
    const port = this.centerServer?.listeningPort ?? this.config?.listenPort ?? MESH_DEFAULT_PORT;
    return normalizePersistedConnectionAddressConfig(this.config?.connectionAddresses, port);
  }

  getReachableWebUrls(): string[] {
    const port = this.centerServer?.listeningPort ?? this.config?.listenPort ?? MESH_DEFAULT_PORT;
    const connectionAddresses = this.getEffectiveConnectionAddresses();
    const hints = detectLocalInterfaceHints();
    const plan = resolveMeshConnectionPlan({
      config: connectionAddresses,
      listenPort: port,
      listenHost: this.activeListenHost,
      discoveredLanIpv4s: hints.lanIpv4s,
    });
    const out: string[] = [];
    const seen = new Set<string>();
    const pushUrl = (raw: string) => {
      const normalized = raw.replace(/\/+$/, '');
      if (!seen.has(normalized)) {
        seen.add(normalized);
        out.push(normalized);
      }
    };
    const webCfg = this.webAuth.getConfig();
    if (webCfg.passkeyRpId) {
      pushUrl(port === 443 ? `https://${webCfg.passkeyRpId}` : `https://${webCfg.passkeyRpId}:${port}`);
    }
    for (const origin of plan.origins) {
      pushUrl(origin);
    }
    if (out.length === 0) {
      pushUrl(`https://127.0.0.1:${port}`);
    }
    return out;
  }

  getSnapshot(): MeshNodeSnapshot {
    const port = this.centerServer?.listeningPort ?? this.config?.listenPort ?? MESH_DEFAULT_PORT;
    const connectionAddresses = this.getEffectiveConnectionAddresses();
    const hints = detectLocalInterfaceHints();
    const plan = resolveMeshConnectionPlan({
      config: connectionAddresses,
      listenPort: port,
      listenHost: this.activeListenHost,
      discoveredLanIpv4s: hints.lanIpv4s,
    });
    const isLocalCenter = Boolean(this.config?.centerSecret);
    const centerEndpoints = isLocalCenter
      ? (this.config?.centerEndpoints ?? plan.origins)
      : (this.config?.centerEndpoints ?? this.state?.centerEndpoints ?? []);
    const webAdmin = this.webAuth.getAdminSnapshot();
    const webUrls = webAdmin.enabled ? this.getReachableWebUrls() : [];
    return {
      running: this.running,
      initialized: Boolean(this.config && this.state),
      networkId: this.state?.networkId ?? null,
      networkName: this.state?.networkName ?? null,
      networkMode: this.state?.networkMode ?? null,
      accountId: this.config?.accountId ?? null,
      deviceId: this.config?.deviceSecret.deviceId ?? null,
      deviceFingerprint: this.config
        ? formatShortDeviceFingerprint(this.config.deviceSecret.deviceId)
        : null,
      deviceName: this.config?.deviceName ?? os.hostname(),
      deviceClass: this.config?.deviceClass ?? 'personal',
      centerRole: this.centerServer?.currentRole ?? this.config?.centerRole ?? null,
      listenPort: this.centerServer?.listeningPort ?? (this.config?.listenInbound ? this.config.listenPort : null),
      centerEndpoints,
      connectionAddresses,
      resolvedEndpoints: plan.endpoints,
      detectedLanIpv4s: hints.lanIpv4s,
      detectedTailscaleIpv4s: hints.tailscaleIpv4s,
      caFingerprint: this.centerServer?.rootCaFingerprint?.base32 ?? this.config?.centerCaPin ?? null,
      controlTerm: this.state?.controlTerm ?? 0,
      latestSeq: this.state?.latestSeq ?? -1,
      loopbackOrigin: this.loopbackAdapter?.origin ?? null,
      loopbackToken: this.loopbackAdapter?.bearerToken ?? null,
      relayConnected: this.relayClients.some((r) => r.isConnected),
      devicesCount: this.state ? [...this.state.devices.values()].filter((d) => d.active).length : 0,
      accountsCount: this.state ? [...this.state.accounts.values()].filter((a) => a.active).length : 0,
      grantsCount: this.state ? [...this.state.grants.values()].filter((g) => !g.revoked).length : 0,
      webEnabled: webAdmin.enabled,
      webAuthMode: webAdmin.authMode,
      webPasskeyCount: webAdmin.passkeys.length,
      webActiveSessionCount: webAdmin.activeSessions.length,
      webPasskeyRpId: webAdmin.passkeyRpId,
      webUrls,
    };
  }

  /**
   * Creates a brand-new Personal or Team Mesh network on this device and starts
   * the single-port `8787` Center + Peer + Relay server.
   */
  async createNetwork(input: {
    mode: MeshNetworkMode;
    networkName?: string;
    port?: number;
    listenHost?: string;
    allowPortFallback?: boolean;
    ownerDisplayName?: string;
    ownerEmail?: string;
    ownerPassword?: string;
    deviceName?: string;
    connectionAddresses?: Partial<MeshConnectionAddressConfig>;
  }): Promise<MeshNodeSnapshot> {
    if (input.mode === 'team' && (!input.ownerEmail?.trim() || !input.ownerPassword)) {
      throw new Error('Team mode requires ownerEmail and ownerPassword on the Center device');
    }

    const port = input.port ?? MESH_DEFAULT_PORT;
    const connectionAddresses = validateMeshConnectionAddressConfig(
      input.connectionAddresses ?? DEFAULT_MESH_CONNECTION_ADDRESSES,
      port || MESH_DEFAULT_PORT
    );

    const deviceSecret = generateDeviceKeyBundle();
    const centerSecret = generateDeviceKeyBundle();
    const ownerAccountId = `acc_${crypto.randomBytes(8).toString('hex')}`;
    const ownerMembershipId = `mem_${crypto.randomBytes(10).toString('hex')}`;
    const deviceName = input.deviceName?.trim() || os.hostname() || 'LodyNest Device';

    const listenHost = input.listenHost ?? '0.0.0.0';
    this.activeListenHost = listenHost;
    const tempCenter = new MeshCenterServer({
      dataDir: this.dataDir,
      store: this.store,
      centerSecret,
      peerSecret: deviceSecret,
      role: 'primary',
      port,
      listenHost,
      allowPortFallback: input.mode === 'personal' ? (input.allowPortFallback ?? true) : false,
      webDistDir: this.webDistDir,
      webAuth: this.webAuth,
      connectionAddresses,
      resolveRemoteAddress: this.resolveRemoteAddress,
      getNowWallMs: () => this.getClock().wallMs,
      onDirectPeerConnected: (link) => this.router?.registerLink(link),
      onControlStateUpdated: (next) => this.applyLocalStateUpdate(next),
      onDeviceRevokedOrSuspended: (devId, reason) => this.router?.disconnectPeer(devId, reason),
    });

    const started = await tempCenter.start();
    const reachable = buildReachableOrigins(started.port, listenHost, connectionAddresses);
    const centerEndpoints = reachable.origins;

    const proof = createDevicePossessionProof({
      networkId: 'genesis',
      accountId: ownerAccountId,
      secretBundle: deviceSecret,
    });
    const now = this.getClock().wallMs;
    const genesis = signControlRecord({
      seq: 0,
      prevHash: '0'.repeat(64),
      controlTerm: 1,
      op: {
        opTag: MeshOpTag.Genesis,
        payload: {
          networkName: input.networkName?.trim() || `${deviceName} Mesh`,
          networkMode: input.mode,
          ownerAccountId,
          ownerMembershipId,
          ownerDisplayName: input.ownerDisplayName?.trim() || 'Owner',
          ownerDeviceName: deviceName,
          ownerDeviceBundle: deviceSecret.publicBundle,
          ownerDeviceProof: proof,
          centerPublicKey: centerSecret.publicBundle.signPk,
          centerDeviceId: centerSecret.deviceId,
          centerEndpoints,
          createdAt: now,
        },
      },
      signerSecret: deviceSecret,
    });

    const state = verifyControlLog([genesis]);
    this.store.replaceControlLog([genesis]);
    this.store.saveHighWaterMark(createHighWaterMark(state));

    if (input.mode === 'team') {
      this.store.upsertTeamAccount({
        accountId: ownerAccountId,
        email: input.ownerEmail!.trim().toLowerCase(),
        displayName: input.ownerDisplayName?.trim() || 'Owner',
        passwordHash: hashAccountPassword(input.ownerPassword!),
        role: 'owner',
        membershipId: ownerMembershipId,
        status: 'active',
        createdAt: now,
        updatedAt: now,
      });
    }

    this.state = state;
    this.centerServer = tempCenter;
    this.centerServer.reloadVerifiedState();

    this.saveConfig({
      version: 1,
      networkId: state.networkId,
      networkMode: input.mode,
      accountId: ownerAccountId,
      membershipId: ownerMembershipId,
      deviceName,
      deviceClass: 'personal',
      deviceSecret,
      centerSecret,
      centerRole: 'primary',
      centerEndpoints,
      centerCaCertPem: tempCenter.rootCaCertPem,
      centerCaPin: started.caFingerprint.base32,
      listenInbound: true,
      listenPort: started.port,
      allowRemoteTerminal: false,
      allowRemoteFiles: false,
      connectionAddresses,
    });

    await this.wireRuntimePlanes(listenHost);
    await this.refreshFreshness();
    return this.getSnapshot();
  }

  /**
   * Upgrades an existing Personal Network in-place to Team Mode without
   * changing `networkId`, re-pairing existing devices, or migrating workspaces.
   */
  async upgradeToTeamMode(input: {
    ownerEmail: string;
    ownerPassword: string;
    ownerDisplayName?: string;
    centerEndpoints?: string[];
  }): Promise<MeshNodeSnapshot> {
    if (!this.config || !this.state || !this.centerServer) {
      throw new Error('Mesh network must be initialized on a Center device to upgrade');
    }
    if (this.state.networkMode === 'team') {
      return this.getSnapshot();
    }
    const endpoints =
      input.centerEndpoints && input.centerEndpoints.length > 0
        ? input.centerEndpoints
        : this.config.centerEndpoints;

    const record = signControlRecord({
      seq: this.state.latestSeq + 1,
      prevHash: this.state.headHash,
      controlTerm: this.state.controlTerm,
      op: {
        opTag: MeshOpTag.UpgradeToTeamMode,
        payload: {
          centerDeviceId: this.config.centerSecret!.deviceId,
          centerPublicKey: this.config.centerSecret!.publicBundle.signPk,
          centerEndpoints: endpoints,
          upgradedAt: this.getClock().wallMs,
        },
      },
      signerSecret: this.config.deviceSecret,
    });

    await this.appendControlRecordToCenter(record);

    const now = this.getClock().wallMs;
    this.store.upsertTeamAccount({
      accountId: this.config.accountId,
      email: input.ownerEmail.trim().toLowerCase(),
      displayName: input.ownerDisplayName?.trim() || this.config.deviceName,
      passwordHash: hashAccountPassword(input.ownerPassword),
      role: 'owner',
      membershipId: this.config.membershipId,
      status: 'active',
      createdAt: now,
      updatedAt: now,
    });

    this.saveConfig({
      ...this.config,
      networkMode: 'team',
      centerEndpoints: endpoints,
    });
    return this.getSnapshot();
  }

  /**
   * Starts a previously configured Mesh node (Center, Standby, Recovery-Readonly, or Peer).
   */
  async start(options?: {
    overrideRole?: CenterServerRole;
    listenHost?: string;
    allowPortFallback?: boolean;
  }): Promise<MeshNodeSnapshot> {
    if (this.running) return this.getSnapshot();
    if (!this.config) {
      throw new Error('Mesh node is not initialized; call createNetwork or join first');
    }

    const listenHost = options?.listenHost ?? '0.0.0.0';
    this.activeListenHost = listenHost;
    const connectionAddresses = this.getEffectiveConnectionAddresses();
    if (this.config.listenInbound || this.config.centerSecret || this.webAuth.isWebEnabled()) {
      const role =
        options?.overrideRole ??
        this.config.centerRole ??
        (this.config.centerSecret ? 'primary' : 'standby');
      const centerSecret = this.config.centerSecret ?? this.config.deviceSecret;
      this.centerServer = new MeshCenterServer({
        dataDir: this.dataDir,
        store: this.store,
        centerSecret,
        peerSecret: this.config.deviceSecret,
        role,
        port: this.config.listenPort,
        listenHost,
        allowPortFallback: options?.allowPortFallback ?? this.config.networkMode === 'personal',
        webDistDir: this.webDistDir,
        webAuth: this.webAuth,
        connectionAddresses,
        resolveRemoteAddress: this.resolveRemoteAddress,
        getNowWallMs: () => this.getClock().wallMs,
        onDirectPeerConnected: (link) => this.router?.registerLink(link),
        onControlStateUpdated: (next) => this.applyLocalStateUpdate(next),
        onDeviceRevokedOrSuspended: (devId, reason) => this.router?.disconnectPeer(devId, reason),
      });
      const started = await this.centerServer.start();
      if (this.config.centerSecret && role === 'primary') {
        const nextEndpoints = buildReachableOrigins(
          started.port,
          listenHost,
          connectionAddresses
        ).origins;
        this.saveConfig({
          ...this.config,
          listenPort: started.port,
          centerEndpoints: nextEndpoints,
          connectionAddresses,
          centerCaCertPem: this.centerServer.rootCaCertPem,
          centerCaPin: started.caFingerprint.base32,
        });
      }
    }

    await this.wireRuntimePlanes(listenHost);
    try {
      await this.syncControlLogFromCenter();
      await this.refreshFreshness();
    } catch {
      // Center may be offline at boot; node continues operating locally & with valid cached direct state
    }
    return this.getSnapshot();
  }

  /**
   * Updates this device's Mesh connection address policy (LAN default, optional
   * explicit Tailscale IP/MagicDNS, optional explicit Public domain/IP).
   * Regenerates leaf TLS SANs (preserving Root CA pin) and applies the new
   * inbound scope filter immediately when the node is running.
   */
  async updateConnectionAddresses(
    input: Partial<MeshConnectionAddressConfig>
  ): Promise<MeshNodeSnapshot> {
    if (!this.config || !this.state) {
      throw new Error('Mesh node is not initialized');
    }
    const effectivePort = this.centerServer?.listeningPort ?? this.config.listenPort;
    const validated = validateMeshConnectionAddressConfig(input, effectivePort);
    const isPrimaryCenter = Boolean(
      this.config.centerSecret && (this.centerServer?.currentRole ?? this.config.centerRole ?? 'primary') === 'primary'
    );
    const nextPlan = buildReachableOrigins(effectivePort, this.activeListenHost, validated);

    this.saveConfig({
      ...this.config,
      connectionAddresses: validated,
      ...(isPrimaryCenter ? { centerEndpoints: nextPlan.origins } : {}),
    });

    if (this.running && this.centerServer) {
      const prevRole = this.centerServer.currentRole;
      const prevListenHost = this.activeListenHost;
      await this.stop();
      await this.start({ overrideRole: prevRole, listenHost: prevListenHost });
    } else if (this.centerServer) {
      this.centerServer.setConnectionAddresses(validated);
    }

    return this.getSnapshot();
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.freshnessTimer) {
      clearInterval(this.freshnessTimer);
      this.freshnessTimer = null;
    }
    this.activeMdnsHandle?.stop();
    this.activeMdnsHandle = null;
    this.webBridge?.dispose();
    this.webBridge = null;
    this.centerServer?.setWebBridge(null);
    this.hostSidecar?.close();
    this.hostSidecar = null;
    this.router?.closeAll();
    this.router = null;
    for (const rc of this.relayClients) rc.close();
    this.relayClients = [];
    if (this.loopbackAdapter) {
      await this.loopbackAdapter.stop();
      this.loopbackAdapter = null;
    }
    if (this.centerServer) {
      await this.centerServer.stop();
      this.centerServer = null;
    }
  }

  close(): void {
    this.store.close();
  }

  private getHostPolicy(): HostLocalPolicy {
    return {
      blockedDeviceIds: this.store.getLocallyBlockedPeers(),
      allowRemoteTerminal: this.config?.allowRemoteTerminal === true,
      allowRemoteFiles: this.config?.allowRemoteFiles === true,
    };
  }

  private applyLocalStateUpdate(next: VerifiedMeshState): void {
    this.state = next;
    // Immediately sever any peer whose device or account was revoked!
    for (const devId of next.revokedDeviceIds) {
      this.router?.disconnectPeer(devId, 'revoked');
    }
  }

  private async wireRuntimePlanes(listenHost = '0.0.0.0'): Promise<void> {
    if (!this.config || !this.state) return;
    const cfg = this.config;

    this.hostSidecar = new MeshHostCliSidecar({
      store: this.store,
      localHostAdapter: this.localHostAdapter,
      getHostDeviceId: () => cfg.deviceSecret.deviceId,
      getVerifiedState: () => this.state!,
      getFreshnessAnchor: () => this.freshnessAnchor,
      getBootId: () => this.bootId,
      getClock: this.getClock,
      getHostPolicy: () => this.getHostPolicy(),
      isHostActiveCenter: () =>
        Boolean(this.centerServer && this.centerServer.currentRole === 'primary'),
      emitPeerTopic: (remoteDeviceId, topic, payload) =>
        this.router?.emitToPeer(remoteDeviceId, topic, payload) ?? false,
    });

    const resolvePeerBundle = (deviceId: string): DevicePublicKeyBundle | null => {
      if (this.store.getLocallyBlockedPeers().has(deviceId)) return null;
      const dev = this.state?.devices.get(deviceId);
      if (!dev || !dev.active) return null;
      const acc = this.state?.accounts.get(dev.accountId);
      if (!acc || !acc.active || acc.membershipId !== dev.membershipId) return null;
      const teamRow = this.store.getTeamAccountById(acc.accountId);
      if (teamRow && teamRow.status !== 'active') return null;
      return dev.bundle;
    };

    // Connect outbound to configured Center/Standby WSS relay(s) with strict TLS verification
    for (const rc of this.relayClients) rc.close();
    this.relayClients = [];
    const isPrimaryCenterNode = Boolean(
      this.centerServer && cfg.centerSecret && this.centerServer.currentRole === 'primary'
    );
    const relayTargets = isPrimaryCenterNode
      ? [`https://127.0.0.1:${this.centerServer!.listeningPort}`]
      : cfg.centerEndpoints;
    for (const endpoint of relayTargets) {
      const rc = new MeshRelayClient({
        relayOrigin: endpoint,
        networkId: this.state.networkId,
        localSecret: cfg.deviceSecret,
        resolvePeerBundle,
        caCertPem: cfg.centerCaCertPem,
        allowSelfSignedPeer: false,
        autoReconnect: true,
      });
      rc.on('tunnel', (link: MeshFrameLink) => this.router?.registerLink(link));
      this.relayClients.push(rc);
    }

    this.router = new MeshPeerRouter({
      networkId: this.state.networkId,
      localSecret: cfg.deviceSecret,
      resolvePeerBundle,
      getPeerCandidates: (deviceId) => this.store.getPeerEndpoints(deviceId),
      getRelayClients: () => this.relayClients,
      requestHandler: async (req) => {
        return await this.hostSidecar!.handleRpc({
          requestId: req.requestId,
          method: req.method,
          params: req.params,
          remoteDeviceId: req.remoteDeviceId,
          emitProgress: req.emitProgress,
        });
      },
    });
    this.router.onPeerDisconnected((devId) => {
      this.hostSidecar?.handlePeerDisconnected(devId);
    });

    this.webBridge?.dispose();
    this.webBridge = new MeshWebBridge(this.createUnifiedIpcController());
    this.centerServer?.setWebBridge(this.webBridge);

    for (const rc of this.relayClients) {
      try {
        await rc.connect(3_000);
      } catch {
        // Relay optional when Center is temporarily unreachable
      }
    }

    // Register own inbound direct endpoints on Center strictly honoring this device's connectionAddresses policy!
    if (cfg.listenInbound && this.centerServer) {
      const reachable = buildReachableOrigins(
        this.centerServer.listeningPort,
        listenHost,
        this.getEffectiveConnectionAddresses()
      );
      this.store.upsertPeerEndpoints(cfg.deviceSecret.deviceId, reachable.candidates);
      try {
        await this.authedCenterPost('/mesh/v1/discovery/register', {
          endpoints: reachable.candidates,
        });
      } catch {
        // Ignore if center unreachable
      }
    }

    // Start background Primary Freshness Lease renewal (every 10m < 15m cross-account hard cap)
    if (this.freshnessTimer) clearInterval(this.freshnessTimer);
    this.freshnessTimer = setInterval(() => {
      if (!this.running) return;
      void this.refreshFreshness().catch(() => {
        // Center temporarily unreachable; freshness anchor ages out safely per dual-clock cap
      });
    }, 10 * 60 * 1000);
    this.freshnessTimer.unref();

    // Start strictly loopback (`127.0.0.1:0`) adapter for Desktop MeshPlatformProvider
    this.loopbackAdapter = new MeshLoopbackAdapter({
      getMeshSnapshot: async () => this.getSnapshot() as unknown as Record<string, unknown>,
      listUnifiedWorkspaces: async () => await this.listUnifiedWorkspaces(),
      listSessions: async (hostDeviceId, workspaceId) => {
        if (hostDeviceId === cfg.deviceSecret.deviceId) {
          return { sessions: await this.localHostAdapter.listSessions(workspaceId) };
        }
        const wsList = await this.listRemoteWorkspaces(hostDeviceId);
        const match = wsList.workspaces.find((w) => w.workspaceId === workspaceId);
        return { sessions: match?.sessions ?? [] };
      },
      readSessionHistory: async (hostDeviceId, workspaceId, sessionId) => {
        if (hostDeviceId === cfg.deviceSecret.deviceId) {
          return { history: await this.localHostAdapter.readSessionHistory(workspaceId, sessionId) };
        }
        return await this.readRemoteHistory(hostDeviceId, workspaceId, sessionId);
      },
      sendSessionMessage: async (input) => {
        if (input.hostDeviceId === cfg.deviceSecret.deviceId) {
          const turnId = `lturn_${crypto.randomBytes(8).toString('hex')}`;
          return await this.localHostAdapter.sendSessionChat({
            workspaceId: input.workspaceId,
            sessionId: input.sessionId,
            userTurnId: turnId,
            text: input.text,
            requesterAccountId: cfg.accountId,
          });
        }
        return await this.sendRemoteMessage({
          targetDeviceId: input.hostDeviceId,
          workspaceId: input.workspaceId,
          sessionId: input.sessionId,
          text: input.text,
          requestId: input.requestId,
        });
      },
    });
    await this.loopbackAdapter.start();
    this.running = true;
  }

  private get primaryCenterOrigin(): string {
    if (this.centerServer && this.centerServer.currentRole === 'primary') {
      return `https://127.0.0.1:${this.centerServer.listeningPort}`;
    }
    const origin = this.lastWorkingCenterOrigin ?? this.config?.centerEndpoints[0];
    if (!origin) throw new Error('No Center endpoint configured');
    return origin;
  }

  private get centerCandidateOrigins(): string[] {
    if (this.centerServer && this.centerServer.currentRole === 'primary') {
      return [`https://127.0.0.1:${this.centerServer.listeningPort}`];
    }
    const configured = this.config?.centerEndpoints ?? [];
    const seen = new Set<string>();
    const out: string[] = [];
    if (this.lastWorkingCenterOrigin && configured.includes(this.lastWorkingCenterOrigin)) {
      seen.add(this.lastWorkingCenterOrigin);
      out.push(this.lastWorkingCenterOrigin);
    }
    for (const ep of configured) {
      if (!seen.has(ep)) {
        seen.add(ep);
        out.push(ep);
      }
    }
    if (out.length === 0) throw new Error('No Center endpoint configured');
    return out;
  }

  private async authedCenterGet<T>(pathname: string, query = ''): Promise<{ status: number; body: T }> {
    if (!this.config) throw new Error('Not initialized');
    const search = query ? (query.startsWith('?') ? query : `?${query}`) : '';
    const origins = this.centerCandidateOrigins;
    const perOriginTimeoutMs = origins.length > 1 ? 5_000 : 10_000;
    let lastErr: unknown;
    for (const origin of origins) {
      const headers = buildDeviceHttpAuthHeaders({
        networkId: this.config.networkId,
        method: 'GET',
        pathname,
        search,
        bodyBytes: '',
        deviceSecret: this.config.deviceSecret,
        timestampMs: this.getClock().wallMs,
      });
      try {
        const res = await pinnedHttpsJson<T>({
          origin,
          pathname: `${pathname}${search}`,
          method: 'GET',
          headers,
          caCertPem: this.config.centerCaCertPem,
          expectedPinBase32: this.config.centerCaPin,
          timeoutMs: perOriginTimeoutMs,
        });
        this.lastWorkingCenterOrigin = origin;
        return { status: res.status, body: res.body };
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr ?? 'Center unreachable'));
  }

  private async authedCenterPost<T>(pathname: string, body: unknown): Promise<{ status: number; body: T }> {
    if (!this.config) throw new Error('Not initialized');
    const rawBody = JSON.stringify(body);
    const origins = this.centerCandidateOrigins;
    const perOriginTimeoutMs = origins.length > 1 ? 5_000 : 10_000;
    let lastErr: unknown;
    for (const origin of origins) {
      const headers = buildDeviceHttpAuthHeaders({
        networkId: this.config.networkId,
        method: 'POST',
        pathname,
        search: '',
        bodyBytes: rawBody,
        deviceSecret: this.config.deviceSecret,
        timestampMs: this.getClock().wallMs,
      });
      try {
        const res = await pinnedHttpsJson<T>({
          origin,
          pathname,
          method: 'POST',
          headers,
          rawBody,
          caCertPem: this.config.centerCaCertPem,
          expectedPinBase32: this.config.centerCaPin,
          timeoutMs: perOriginTimeoutMs,
        });
        this.lastWorkingCenterOrigin = origin;
        return { status: res.status, body: res.body };
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr ?? 'Center unreachable'));
  }

  async syncControlLogFromCenter(): Promise<VerifiedMeshState> {
    if (!this.config) throw new Error('Not initialized');
    const since = this.state?.latestSeq ?? -1;
    const res = await this.authedCenterGet<{ records: SignedControlRecord[] }>(
      '/mesh/v1/control/log',
      `since=${since}`
    );
    if (res.status !== 200) {
      throw new Error(`Failed to fetch control log (HTTP ${res.status})`);
    }
    const existing = this.store.getControlLog();
    const combined = [...existing, ...(res.body.records ?? [])];
    const hw = this.store.getHighWaterMark(this.config.networkId);
    const verified = verifyControlLog(combined, hw ?? undefined);
    for (const r of res.body.records ?? []) {
      this.store.appendControlRecord(r);
    }
    this.store.saveHighWaterMark(createHighWaterMark(verified));
    this.applyLocalStateUpdate(verified);
    return verified;
  }

  async appendControlRecordToCenter(record: SignedControlRecord): Promise<VerifiedMeshState> {
    const res = await this.authedCenterPost<{ ok?: boolean; error?: string; message?: string }>(
      '/mesh/v1/control/append',
      { record }
    );
    if (res.status !== 200 || !res.body.ok) {
      throw new Error(`Center rejected control record: ${res.body.error ?? res.body.message ?? res.status}`);
    }
    return await this.syncControlLogFromCenter();
  }

  /**
   * Refreshes the dual-clock freshness anchor strictly from the active Primary Center
   * using a random challenge nonce captured BEFORE network I/O. Standby responses fail.
   */
  async refreshFreshness(): Promise<VerifiedFreshnessAnchor> {
    if (!this.config || !this.state) throw new Error('Not initialized');
    const startedAt = this.getClock();
    const nonce = crypto.randomBytes(16).toString('hex');
    const res = await this.authedCenterGet<{ lease?: PrimaryFreshnessLease; error?: string }>(
      '/mesh/v1/freshness',
      `nonce=${nonce}`
    );
    if (res.status !== 200 || !res.body.lease) {
      throw new Error(`Freshness lease refused: ${res.body.error ?? res.status}`);
    }
    if (res.body.lease.latestCommitSeq > this.state.latestSeq) {
      await this.syncControlLogFromCenter();
    }
    if (
      !verifyPrimaryFreshnessLease({
        lease: res.body.lease,
        state: this.state,
        expectedClientNonce: nonce,
      })
    ) {
      throw new Error('Invalid or non-primary freshness lease signature');
    }
    this.freshnessAnchor = {
      controlTerm: res.body.lease.controlTerm,
      commitSeq: res.body.lease.latestCommitSeq,
      startedAt,
      bootId: this.bootId,
    };
    return this.freshnessAnchor;
  }

  // --- Personal Pairing (128-bit Pairing Code + LAN mDNS/SPAKE2 Short Code) ---

  async startPersonalPairing(options?: {
    ttlMs?: number;
    withLanShortCode?: boolean;
    enableMdns?: boolean;
  }): Promise<{
    pairUri: string;
    pairSecret: string;
    lookupId: string;
    lanShortCode?: string;
    pairSessionId?: string;
    expiresAt: number;
  }> {
    // One-click zero-wizard: auto-create personal network if not yet initialized!
    if (!this.config || !this.state) {
      await this.createNetwork({ mode: 'personal', allowPortFallback: true });
    }
    const cfg = this.config!;
    const state = this.state!;
    const ttlMs = options?.ttlMs ?? 5 * 60 * 1000;
    const expiresAt = this.getClock().wallMs + ttlMs;
    const pairSecret = generatePairSecret();
    const { lookupId } = derivePairingKeys(pairSecret, state.networkId);

    const pairUri = encodePersonalPairingUri({
      version: 1,
      pairSecret,
      networkId: state.networkId,
      accountId: cfg.accountId,
      pin: cfg.centerCaPin ?? '',
      endpoints: cfg.centerEndpoints,
      expiresAt,
      networkName: state.networkName,
    });

    let lanShortCode: string | undefined;
    let pairSessionId: string | undefined;
    const addrCfg = this.getEffectiveConnectionAddresses();
    if (options?.withLanShortCode && this.centerServer && addrCfg.allowLan) {
      lanShortCode = generateLanShortCode();
      pairSessionId = `lps_${crypto.randomBytes(8).toString('hex')}`;
      this.centerServer.registerLanShortCodeSession({
        pairSessionId,
        shortCode: lanShortCode,
        accountId: this.config?.accountId,
        ttlMs: Math.min(ttlMs, 180_000),
      });
      if (options.enableMdns) {
        this.activeMdnsHandle?.stop();
        const reachable = buildReachableOrigins(
          this.centerServer.listeningPort,
          this.activeListenHost,
          addrCfg
        );
        this.activeMdnsHandle = startEphemeralLanPairingAdvertiser({
          pairSessionId,
          displayName: cfg.deviceName,
          host: reachable.mdnsHost,
          port: this.centerServer.listeningPort,
          deviceFingerprint: formatShortDeviceFingerprint(cfg.deviceSecret.deviceId),
        });
      }
    }

    return {
      pairUri,
      pairSecret,
      lookupId,
      ...(lanShortCode ? { lanShortCode, pairSessionId } : {}),
      expiresAt,
    };
  }

  /**
   * Joiner (Device B) submits its device bundle & account-bound possess proof
   * via blind 128-bit pairing rendezvous and persists pending state (`0600`)
   * so polling / finalization succeeds end-to-end across restarts.
   */
  async submitPersonalPairingRequest(input: {
    pairUri: string;
    deviceName?: string;
    deviceClass?: 'personal' | 'headless-host';
  }): Promise<{
    lookupId: string;
    pairSecret: string;
    networkId: string;
    origin: string;
    pin: string;
    caCertPem?: string;
    pendingSecret: DeviceSecretKeyBundle;
    deviceName: string;
    deviceClass: 'personal' | 'headless-host';
  }> {
    const ticket = decodePersonalPairingUri(input.pairUri);
    if (this.getClock().wallMs > ticket.expiresAt) {
      throw new Error('Pairing code has expired');
    }
    const pendingSecret = generateDeviceKeyBundle();
    const deviceName = input.deviceName?.trim() || os.hostname() || 'Paired Device';
    const deviceClass = input.deviceClass ?? 'personal';
    const { lookupId, requestKey } = derivePairingKeys(ticket.pairSecret, ticket.networkId);

    const proof = ticket.accountId
      ? createDevicePossessionProof({
          networkId: ticket.networkId,
          accountId: ticket.accountId,
          secretBundle: pendingSecret,
        })
      : undefined;

    const requestBox = sealPairingMessage(requestKey, 'request', ticket.networkId, {
      deviceName,
      deviceClass,
      bundle: pendingSecret.publicBundle,
      ...(proof ? { proof } : {}),
    });

    let connectedOrigin: string | null = null;
    let peerCertPem: string | undefined;
    for (const origin of ticket.endpoints) {
      try {
        const res = await pinnedHttpsJson({
          origin,
          pathname: '/mesh/v1/pair/request',
          method: 'POST',
          body: { lookupId, requestBox },
          expectedPinBase32: ticket.pin,
        });
        if (res.status === 200) {
          connectedOrigin = origin;
          peerCertPem = res.caCertPem;
          break;
        }
      } catch {
        // Try next candidate endpoint
      }
    }
    if (!connectedOrigin) {
      throw new Error('Could not reach any candidate endpoint in pairing code');
    }

    const pending = {
      lookupId,
      pairSecret: ticket.pairSecret,
      networkId: ticket.networkId,
      origin: connectedOrigin,
      pin: ticket.pin,
      caCertPem: peerCertPem,
      pendingSecret,
      deviceName,
      deviceClass,
    };
    this.savePendingPairState(pending);
    return pending;
  }

  /**
   * Approver (Device A) decrypts the pending pairing request, shows fingerprint,
   * and upon explicit user approval signs `BindDevice` + posts encrypted approval bundle.
   */
  async approvePersonalPairingRequest(input: {
    lookupId: string;
    pairSecret: string;
    pairSessionId?: string;
  }): Promise<{ approvedDeviceId: string; deviceName: string; deviceClass: MeshDeviceClass }> {
    if (!this.config || !this.state) throw new Error('Not initialized');

    // If a peer completed LAN SPAKE2 confirmation for this pairing session, approve it directly.
    if (input.pairSessionId && this.centerServer) {
      const lanPeer = this.centerServer.getLanShortCodePendingPeer(input.pairSessionId);
      if (lanPeer) {
        const newDeviceId = computeDeviceId(lanPeer.bundle);
        if (
          !verifyDevicePossessionProof({
            networkId: this.state.networkId,
            accountId: this.config.accountId,
            publicBundle: lanPeer.bundle,
            proof: lanPeer.proof,
          })
        ) {
          throw new Error('LAN pairing peer did not provide a valid account-bound possession proof');
        }
        const bindRec = signControlRecord({
          seq: this.state.latestSeq + 1,
          prevHash: this.state.headHash,
          controlTerm: this.state.controlTerm,
          op: {
            opTag: MeshOpTag.BindDevice,
            payload: {
              accountId: this.config.accountId,
              membershipId: this.config.membershipId,
              deviceName: lanPeer.deviceName,
              deviceClass: lanPeer.deviceClass,
              bundle: lanPeer.bundle,
              proof: lanPeer.proof,
              boundAt: this.getClock().wallMs,
            },
          },
          signerSecret: this.config.deviceSecret,
        });
        await this.appendControlRecordToCenter(bindRec);
        const approved = this.centerServer.approveLanShortCodePeer(input.pairSessionId, {
          networkId: this.state.networkId,
          networkMode: this.state.networkMode,
          accountId: this.config.accountId,
          membershipId: this.config.membershipId,
          centerEndpoints: this.config.centerEndpoints,
          centerCaCertPem: this.config.centerCaCertPem,
          centerCaPin: this.config.centerCaPin,
          approverDeviceId: this.config.deviceSecret.deviceId,
          controlLog: this.store.getControlLog(),
        });
        if (!approved) {
          throw new Error('Failed to publish LAN pairing approval');
        }
        return {
          approvedDeviceId: newDeviceId,
          deviceName: lanPeer.deviceName,
          deviceClass: lanPeer.deviceClass,
        };
      }
    }

    const { requestKey, approvalKey } = derivePairingKeys(input.pairSecret, this.state.networkId);
    const reqRes = await pinnedHttpsJson<{ requestBox?: AeadBox }>({
      origin: this.primaryCenterOrigin,
      pathname: `/mesh/v1/pair/request/${encodeURIComponent(input.lookupId)}`,
      method: 'GET',
      caCertPem: this.config.centerCaCertPem,
      expectedPinBase32: this.config.centerCaPin,
    });
    if (reqRes.status !== 200 || !reqRes.body.requestBox) {
      throw new Error('Pending pairing request not found');
    }
    const reqPayload = openPairingMessage<{
      deviceName: string;
      deviceClass: 'personal' | 'headless-host';
      bundle: DevicePublicKeyBundle;
      proof?: { signProof: string; transportProof: string };
    }>(requestKey, 'request', this.state.networkId, reqRes.body.requestBox);

    const newDeviceId = computeDeviceId(reqPayload.bundle);
    let boundDirectly = false;
    if (
      reqPayload.proof &&
      verifyDevicePossessionProof({
        networkId: this.state.networkId,
        accountId: this.config.accountId,
        publicBundle: reqPayload.bundle,
        proof: reqPayload.proof,
      })
    ) {
      const bindRec = signControlRecord({
        seq: this.state.latestSeq + 1,
        prevHash: this.state.headHash,
        controlTerm: this.state.controlTerm,
        op: {
          opTag: MeshOpTag.BindDevice,
          payload: {
            accountId: this.config.accountId,
            membershipId: this.config.membershipId,
            deviceName: reqPayload.deviceName,
            deviceClass: reqPayload.deviceClass,
            bundle: reqPayload.bundle,
            proof: reqPayload.proof,
            boundAt: this.getClock().wallMs,
          },
        },
        signerSecret: this.config.deviceSecret,
      });
      await this.appendControlRecordToCenter(bindRec);
      boundDirectly = true;
    }

    const approvalPayload = {
      networkId: this.state.networkId,
      networkMode: this.state.networkMode,
      accountId: this.config.accountId,
      membershipId: this.config.membershipId,
      centerEndpoints: this.config.centerEndpoints,
      centerCaCertPem: this.config.centerCaCertPem,
      centerCaPin: this.config.centerCaPin,
      approverDeviceId: this.config.deviceSecret.deviceId,
      needsPossessBind: !boundDirectly,
      controlLog: this.store.getControlLog(),
    };

    const approvalBox = sealPairingMessage(
      approvalKey,
      'approval',
      this.state.networkId,
      approvalPayload
    );
    const approveRes = await this.authedCenterPost<{ ok?: boolean; error?: string }>(
      '/mesh/v1/pair/approve',
      { lookupId: input.lookupId, approvalBox }
    );
    if (approveRes.status !== 200 || !approveRes.body.ok) {
      throw new Error(`Failed to publish pairing approval: ${approveRes.body.error ?? approveRes.status}`);
    }

    return {
      approvedDeviceId: newDeviceId,
      deviceName: reqPayload.deviceName,
      deviceClass: reqPayload.deviceClass,
    };
  }

  /**
   * Completes Device B's pairing once Device A approved: persists verified control log
   * & local keys without migrating `lw_*`, clears pending pairing state, and starts the node!
   */
  async finalizePersonalPairingJoin(input: {
    pending: Awaited<ReturnType<LodyNestMeshNode['submitPersonalPairingRequest']>>;
    /** Callback on Device A (or RPC) to sign `BindDevice` if ticket predated embedded accountId. */
    submitPossessProof?: (proof: { signProof: string; transportProof: string }) => Promise<void>;
  }): Promise<MeshNodeSnapshot> {
    const { pending } = input;
    const { approvalKey } = derivePairingKeys(pending.pairSecret, pending.networkId);
    const res = await pinnedHttpsJson<{ approvalBox?: AeadBox }>({
      origin: pending.origin,
      pathname: `/mesh/v1/pair/approval/${encodeURIComponent(pending.lookupId)}`,
      method: 'GET',
      expectedPinBase32: pending.pin,
    });
    if (res.status !== 200 || !res.body.approvalBox) {
      throw new Error('Pairing approval not ready yet');
    }
    const approval = openPairingMessage<{
      networkId: string;
      networkMode: MeshNetworkMode;
      accountId: string;
      membershipId: string;
      centerEndpoints: string[];
      centerCaCertPem?: string;
      centerCaPin?: string;
      needsPossessBind?: boolean;
      controlLog?: SignedControlRecord[];
    }>(approvalKey, 'approval', pending.networkId, res.body.approvalBox);

    if (approval.needsPossessBind && input.submitPossessProof) {
      const proof = createDevicePossessionProof({
        networkId: approval.networkId,
        accountId: approval.accountId,
        secretBundle: pending.pendingSecret,
      });
      await input.submitPossessProof(proof);
    }

    if (Array.isArray(approval.controlLog) && approval.controlLog.length > 0) {
      const verified = verifyControlLog(approval.controlLog);
      this.store.replaceControlLog(approval.controlLog);
      this.store.saveHighWaterMark(createHighWaterMark(verified));
      this.state = verified;
    }

    this.saveConfig({
      version: 1,
      networkId: approval.networkId,
      networkMode: approval.networkMode,
      accountId: approval.accountId,
      membershipId: approval.membershipId,
      deviceName: pending.deviceName,
      deviceClass: pending.deviceClass,
      deviceSecret: pending.pendingSecret,
      centerEndpoints: approval.centerEndpoints,
      centerCaCertPem: approval.centerCaCertPem ?? pending.caCertPem,
      centerCaPin: approval.centerCaPin ?? pending.pin,
      // Safe default: newly paired devices remain outbound-only & LAN-only until user opts in!
      listenInbound: false,
      listenPort: MESH_DEFAULT_PORT,
      allowRemoteTerminal: false,
      allowRemoteFiles: false,
      connectionAddresses: { ...DEFAULT_MESH_CONNECTION_ADDRESSES },
    });
    this.savePendingPairState(null);

    await this.syncControlLogFromCenter();
    return await this.start();
  }

  /**
   * Direct helper for binding a device after explicit confirmation with a verified possess proof.
   */
  async bindApprovedDevice(input: {
    accountId?: string;
    membershipId?: string;
    deviceName: string;
    deviceClass: MeshDeviceClass;
    bundle: DevicePublicKeyBundle;
    proof: { signProof: string; transportProof: string };
    replacesDeviceId?: string;
    isAccountReset?: boolean;
  }): Promise<VerifiedMeshState> {
    if (!this.config || !this.state) throw new Error('Not initialized');
    const accountId = input.accountId ?? this.config.accountId;
    const membershipId = input.membershipId ?? this.config.membershipId;
    const rec = signControlRecord({
      seq: this.state.latestSeq + 1,
      prevHash: this.state.headHash,
      controlTerm: this.state.controlTerm,
      op: {
        opTag: MeshOpTag.BindDevice,
        payload: {
          accountId,
          membershipId,
          deviceName: input.deviceName,
          deviceClass: input.deviceClass,
          bundle: input.bundle,
          proof: input.proof,
          ...(input.replacesDeviceId ? { replacesDeviceId: input.replacesDeviceId } : {}),
          ...(input.isAccountReset ? { isAccountReset: true } : {}),
          boundAt: this.getClock().wallMs,
        },
      },
      signerSecret: this.config.deviceSecret,
    });
    return await this.appendControlRecordToCenter(rec);
  }

  /**
   * Discovers nearby LAN peers currently displaying a short-code pairing session via mDNS.
   */
  async discoverLanPairingPeers(timeoutMs = 2_500): Promise<LanPairingAdvertisement[]> {
    return await new Promise<LanPairingAdvertisement[]>((resolve) => {
      let latest: LanPairingAdvertisement[] = [];
      let done = false;
      const handle = startEphemeralLanPairingBrowser((peers) => {
        latest = peers;
      });
      const finish = () => {
        if (done) return;
        done = true;
        handle.stop();
        resolve(latest);
      };
      const timer = setTimeout(finish, timeoutMs);
      timer.unref();
    });
  }

  /**
   * Performs strict 2-round LAN short-code SPAKE2 pairing as Joiner (Device B)
   * against a LAN peer, pinning the peer's leaf TLS cert SHA-256 across all rounds.
   */
  async joinWithLanShortCode(input: {
    origin: string;
    pairSessionId: string;
    shortCode: string;
    deviceName?: string;
    deviceClass?: 'personal' | 'headless-host';
  }): Promise<{
    sharedKey: Buffer;
    pendingSecret: DeviceSecretKeyBundle;
    initiatorId: string;
    tlsCertSha256Hex: string;
    verified: boolean;
  }> {
    const pendingSecret = generateDeviceKeyBundle();
    const deviceName = input.deviceName?.trim() || os.hostname() || 'LAN Device';
    const deviceClass = input.deviceClass ?? 'personal';
    const infoRes = await pinnedHttpsJson<{
      networkId: string;
      peerDeviceId?: string;
    }>({
      origin: input.origin,
      pathname: '/mesh/v1/info',
      method: 'GET',
      allowUnpinnedInfoDiscovery: true,
    });
    if (
      infoRes.status !== 200 ||
      !infoRes.body.networkId ||
      !infoRes.body.peerDeviceId ||
      !infoRes.leafSha256Hex
    ) {
      throw new Error('Could not read LAN peer info');
    }
    const tlsCertSha256Hex = infoRes.leafSha256Hex;
    const context = `${infoRes.body.networkId}|${tlsCertSha256Hex}|${input.pairSessionId}`;
    const initiatorId = infoRes.body.peerDeviceId;

    const spakeB = createSpake2Peer({
      role: 'B',
      password: input.shortCode,
      context,
      idA: initiatorId,
      idB: pendingSecret.deviceId,
    });
    const proof = createDevicePossessionProof({
      networkId: infoRes.body.networkId,
      accountId: 'pending-lan-pair',
      secretBundle: pendingSecret,
    });

    // Round 1 (`init`): pin exact leaf cert SHA-256 from `/info` and fetch initiator's SPAKE2 public point.
    const round1Res = await pinnedHttpsJson<{
      ok?: boolean;
      phase?: string;
      initiatorId?: string;
      initiatorSpakeMsg?: string;
      accountId?: string;
      error?: string;
      remainingAttempts?: number;
    }>({
      origin: input.origin,
      pathname: '/mesh/v1/pair/lan/exchange',
      method: 'POST',
      body: {
        phase: 'init',
        pairSessionId: input.pairSessionId,
        peerId: pendingSecret.deviceId,
        peerSpakeMsg: spakeB.outboundMessage,
        deviceName,
        deviceClass,
        bundle: pendingSecret.publicBundle,
        proof,
      },
      expectedLeafSha256Hex: tlsCertSha256Hex,
    });

    if (
      round1Res.status !== 200 ||
      !round1Res.body.ok ||
      !round1Res.body.initiatorSpakeMsg
    ) {
      throw new Error(`LAN short-code exchange failed: ${round1Res.body.error ?? round1Res.status}`);
    }

    const resB = spakeB.finish(round1Res.body.initiatorSpakeMsg);
    const bindProof = round1Res.body.accountId
      ? createDevicePossessionProof({
          networkId: infoRes.body.networkId,
          accountId: round1Res.body.accountId,
          secretBundle: pendingSecret,
        })
      : undefined;

    // Round 2 (`confirm`): prove we know the short code FIRST before initiator reveals initiatorConfirm.
    const round2Res = await pinnedHttpsJson<{
      ok?: boolean;
      phase?: string;
      initiatorConfirm?: string;
      error?: string;
      remainingAttempts?: number;
    }>({
      origin: input.origin,
      pathname: '/mesh/v1/pair/lan/exchange',
      method: 'POST',
      body: {
        phase: 'confirm',
        pairSessionId: input.pairSessionId,
        peerId: pendingSecret.deviceId,
        peerConfirm: resB.outboundConfirm,
        ...(bindProof ? { bindProof } : {}),
      },
      expectedLeafSha256Hex: tlsCertSha256Hex,
    });

    if (
      round2Res.status !== 200 ||
      !round2Res.body.ok ||
      !round2Res.body.initiatorConfirm
    ) {
      throw new Error(`LAN short-code confirmation failed: ${round2Res.body.error ?? round2Res.status}`);
    }

    const verified = resB.verifyPeerConfirm(round2Res.body.initiatorConfirm);
    if (!verified) {
      throw new Error('LAN short-code SPAKE2 confirmation mismatch (wrong code or MITM)');
    }
    return {
      sharedKey: resB.sharedKey,
      pendingSecret,
      initiatorId,
      tlsCertSha256Hex,
      verified,
    };
  }

  /**
   * Polls encrypted LAN short-code approval using the SPAKE2-derived sharedKey
   * and leaf cert pin.
   */
  async pollLanShortCodeApproval(input: {
    origin: string;
    pairSessionId: string;
    sharedKey: Buffer;
    tlsCertSha256Hex: string;
  }): Promise<{ status: 'awaiting_owner_approval' } | { status: 'approved'; payload: Record<string, unknown> }> {
    const res = await pinnedHttpsJson<{ status?: string; approvalBox?: AeadBox; error?: string }>({
      origin: input.origin,
      pathname: `/mesh/v1/pair/lan/status/${encodeURIComponent(input.pairSessionId)}`,
      method: 'GET',
      headers: {
        'x-mesh-lan-token': computeLanStatusToken(input.sharedKey, input.pairSessionId),
      },
      expectedLeafSha256Hex: input.tlsCertSha256Hex,
    });
    if (res.status === 202) {
      return { status: 'awaiting_owner_approval' };
    }
    if (res.status !== 200 || res.body.status !== 'approved' || !res.body.approvalBox) {
      throw new Error(`LAN pairing status error: ${res.body.error ?? res.status}`);
    }
    const aad = Buffer.from(`lodynest-mesh/lan-approval/v1\0${input.pairSessionId}`, 'utf8');
    const plain = openAead(input.sharedKey, res.body.approvalBox, aad);
    return { status: 'approved', payload: JSON.parse(plain.toString('utf8')) as Record<string, unknown> };
  }

  /**
   * Polls LAN short-code approval and, once approved by the owner, persists the verified
   * control log & device keys and starts the node (mirroring `finalizePersonalPairingJoin`).
   */
  async finalizeLanShortCodeJoin(input: {
    origin: string;
    pairSessionId: string;
    sharedKey: Buffer;
    tlsCertSha256Hex: string;
    pendingSecret: DeviceSecretKeyBundle;
    deviceName: string;
    deviceClass: 'personal' | 'headless-host';
  }): Promise<{ status: 'awaiting_owner_approval' } | { status: 'approved'; snapshot: MeshNodeSnapshot }> {
    const polled = await this.pollLanShortCodeApproval({
      origin: input.origin,
      pairSessionId: input.pairSessionId,
      sharedKey: input.sharedKey,
      tlsCertSha256Hex: input.tlsCertSha256Hex,
    });
    if (polled.status === 'awaiting_owner_approval') {
      return { status: 'awaiting_owner_approval' };
    }
    const approval = polled.payload as {
      networkId?: string;
      networkMode?: MeshNetworkMode;
      accountId?: string;
      membershipId?: string;
      centerEndpoints?: string[];
      centerCaCertPem?: string;
      centerCaPin?: string;
      controlLog?: SignedControlRecord[];
    };
    if (
      !approval.networkId ||
      !approval.networkMode ||
      !approval.accountId ||
      !approval.membershipId ||
      !Array.isArray(approval.centerEndpoints) ||
      approval.centerEndpoints.length === 0
    ) {
      throw new Error('Malformed LAN pairing approval payload');
    }
    if (Array.isArray(approval.controlLog) && approval.controlLog.length > 0) {
      const verified = verifyControlLog(approval.controlLog);
      this.store.replaceControlLog(approval.controlLog);
      this.store.saveHighWaterMark(createHighWaterMark(verified));
      this.state = verified;
    }
    this.saveConfig({
      version: 1,
      networkId: approval.networkId,
      networkMode: approval.networkMode,
      accountId: approval.accountId,
      membershipId: approval.membershipId,
      deviceName: input.deviceName,
      deviceClass: input.deviceClass,
      deviceSecret: input.pendingSecret,
      centerEndpoints: approval.centerEndpoints,
      centerCaCertPem: approval.centerCaCertPem,
      centerCaPin: approval.centerCaPin,
      listenInbound: false,
      listenPort: MESH_DEFAULT_PORT,
      allowRemoteTerminal: false,
      allowRemoteFiles: false,
      connectionAddresses: { ...DEFAULT_MESH_CONNECTION_ADDRESSES },
    });
    await this.syncControlLogFromCenter();
    const snapshot = await this.start();
    return { status: 'approved', snapshot };
  }

  // --- Team Invites, Grants, Revocations & Execution Migration ---

  async createTeamInvite(input: {
    role?: 'admin' | 'member';
    maxUses?: number;
    ttlHours?: number;
    approvalMode?: 'signed-offer' | 'explicit';
    targetEmail?: string;
    note?: string;
  }): Promise<{ inviteId: string; inviteUri: string; expiresAt: number }> {
    if (!this.config || !this.state || this.state.networkMode !== 'team') {
      throw new Error('Team invites require an active Team Mode network');
    }
    const inviteId = `inv_${crypto.randomBytes(8).toString('hex')}`;
    const inviteSecret = crypto.randomBytes(18).toString('base64url');
    const expiresAt = this.getClock().wallMs + (input.ttlHours ?? 24) * 60 * 60 * 1000;
    const offer = createSignedInviteOffer({
      inviteId,
      networkId: this.state.networkId,
      role: input.role ?? 'member',
      maxUses: input.maxUses ?? 1,
      expiresAt,
      approvalMode: input.approvalMode ?? 'signed-offer',
      ...(input.targetEmail ? { targetEmail: input.targetEmail } : {}),
      issuerSecret: this.config.deviceSecret,
    });
    const res = await this.authedCenterPost<{ ok?: boolean; error?: string }>(
      '/mesh/v1/team/invites',
      { offer, inviteSecret, note: input.note }
    );
    if (res.status !== 200 || !res.body.ok) {
      throw new Error(`Failed to register team invite: ${res.body.error ?? res.status}`);
    }
    const inviteUri = encodeTeamInviteUri({
      version: 1,
      inviteId,
      inviteSecret,
      networkId: this.state.networkId,
      pin: this.config.centerCaPin ?? '',
      centerEndpoints: this.config.centerEndpoints,
      expiresAt,
      networkName: this.state.networkName,
      role: offer.role,
    });
    return { inviteId, inviteUri, expiresAt };
  }

  /**
   * Joins a Team Mode network using `lodynest://invite/v1?...` (email + password +
   * generated device keys + possess proof). Keeps local workspaces untouched!
   */
  async joinTeamWithInvite(input: {
    inviteUri: string;
    email: string;
    displayName: string;
    password: string;
    deviceName?: string;
    deviceClass?: 'personal' | 'headless-host';
  }): Promise<
    | { status: 'admitted'; snapshot: MeshNodeSnapshot }
    | { status: 'pending_approval'; approvalId: string; verificationCode: string }
  > {
    const ticket = decodeTeamInviteUri(input.inviteUri);
    if (this.getClock().wallMs > ticket.expiresAt) {
      throw new Error('Team invite has expired');
    }
    const deviceSecret = generateDeviceKeyBundle();
    const deviceName = input.deviceName?.trim() || os.hostname() || 'Team Device';
    const deviceClass = input.deviceClass ?? 'personal';

    let accountIdToUse = `acc_${crypto.randomBytes(8).toString('hex')}`;
    const sendTeamJoin = async (origin: string, accId: string) =>
      await pinnedHttpsJson<{
        status: 'admitted' | 'pending_approval';
        accountId?: string;
        membershipId?: string;
        approvalId?: string;
        verificationCode?: string;
        controlLog?: SignedControlRecord[];
        error?: string;
      }>({
        origin,
        pathname: '/mesh/v1/team/join',
        method: 'POST',
        body: {
          inviteId: ticket.inviteId,
          inviteSecret: ticket.inviteSecret,
          accountId: accId,
          email: input.email,
          displayName: input.displayName,
          password: input.password,
          deviceName,
          deviceClass,
          bundle: deviceSecret.publicBundle,
          proof: createDevicePossessionProof({
            networkId: ticket.networkId,
            accountId: accId,
            secretBundle: deviceSecret,
          }),
        },
        expectedPinBase32: ticket.pin,
        timeoutMs: ticket.centerEndpoints.length > 1 ? 5_000 : 10_000,
      });

    let connectedOrigin: string | null = null;
    let res: Awaited<ReturnType<typeof sendTeamJoin>> | null = null;
    let lastJoinErr: unknown;
    for (const candidateOrigin of ticket.centerEndpoints) {
      try {
        res = await sendTeamJoin(candidateOrigin, accountIdToUse);
        connectedOrigin = candidateOrigin;
        break;
      } catch (err) {
        lastJoinErr = err;
      }
    }
    if (!res || !connectedOrigin) {
      throw new Error(
        `Could not reach any Team Center endpoint in invite: ${lastJoinErr instanceof Error ? lastJoinErr.message : String(lastJoinErr ?? 'unreachable')}`
      );
    }

    // Rejoining an existing removed email: re-sign possess with the existing accountId (still gets fresh membershipId!)
    if (res.status === 409 && res.body.error === 'rejoin_account_id_required' && res.body.accountId) {
      accountIdToUse = res.body.accountId;
      res = await sendTeamJoin(connectedOrigin, accountIdToUse);
    }

    if (res.status === 202 && res.body.status === 'pending_approval') {
      return {
        status: 'pending_approval',
        approvalId: res.body.approvalId!,
        verificationCode: res.body.verificationCode!,
      };
    }
    if (res.status !== 200 || res.body.status !== 'admitted' || !res.body.accountId || !res.body.membershipId) {
      throw new Error(`Team join failed: ${res.body.error ?? res.status}`);
    }

    const log = res.body.controlLog ?? [];
    const verified = verifyControlLog(log);
    this.store.replaceControlLog(log);
    this.store.saveHighWaterMark(createHighWaterMark(verified));
    this.state = verified;

    this.saveConfig({
      version: 1,
      networkId: verified.networkId,
      networkMode: 'team',
      accountId: res.body.accountId,
      membershipId: res.body.membershipId,
      deviceName,
      deviceClass,
      deviceSecret,
      centerEndpoints: ticket.centerEndpoints,
      centerCaCertPem: res.caCertPem,
      centerCaPin: ticket.pin || undefined,
      listenInbound: false,
      listenPort: MESH_DEFAULT_PORT,
      allowRemoteTerminal: false,
      allowRemoteFiles: false,
      connectionAddresses: { ...DEFAULT_MESH_CONNECTION_ADDRESSES },
    });

    const snapshot = await this.start();
    return { status: 'admitted', snapshot };
  }

  async upsertGrant(input: {
    grantId?: string;
    sourceDeviceId?: string;
    granteeAccountId: string;
    scope: MeshGrantScope;
    capabilities: MeshGrantCapabilities;
    transportPolicy?: MeshTransportPolicy;
    expiresAt?: number;
    revoked?: boolean;
  }): Promise<MeshGrant> {
    if (!this.config || !this.state) throw new Error('Not initialized');
    const sourceDeviceId = input.sourceDeviceId ?? this.config.deviceSecret.deviceId;
    const sourceDev = this.state.devices.get(sourceDeviceId);
    if (!sourceDev) throw new Error(`Unknown source device ${sourceDeviceId}`);
    const granteeAcc = this.state.accounts.get(input.granteeAccountId);
    if (!granteeAcc || (!input.revoked && !granteeAcc.active)) {
      throw new Error(`Grantee account ${input.granteeAccountId} is not active`);
    }

    const grantId = input.grantId ?? `gr_${crypto.randomBytes(8).toString('hex')}`;
    const existing = this.state.grants.get(grantId);
    const grant: MeshGrant = {
      grantId,
      grantVersion: existing ? existing.grantVersion + 1 : 1,
      networkId: this.state.networkId,
      ownerAccountId: this.config.accountId,
      ownerMembershipId: this.config.membershipId,
      sourceDeviceId,
      sourceGeneration: sourceDev.generation,
      granteeAccountId: granteeAcc.accountId,
      granteeMembershipId: granteeAcc.membershipId,
      scope: input.scope,
      capabilities: input.capabilities,
      transportPolicy: input.transportPolicy ?? 'direct-or-relay',
      ...(input.expiresAt !== undefined ? { expiresAt: input.expiresAt } : {}),
      revoked: input.revoked === true,
    };

    const rec = signControlRecord({
      seq: this.state.latestSeq + 1,
      prevHash: this.state.headHash,
      controlTerm: this.state.controlTerm,
      op: {
        opTag: MeshOpTag.UpsertGrant,
        payload: { grant, updatedAt: this.getClock().wallMs },
      },
      signerSecret: this.config.deviceSecret,
    });
    await this.appendControlRecordToCenter(rec);
    return grant;
  }

  async revokeGrant(grantId: string): Promise<MeshGrant> {
    if (!this.state) throw new Error('Not initialized');
    const existing = this.state.grants.get(grantId);
    if (!existing) throw new Error(`Grant ${grantId} not found`);
    return await this.upsertGrant({
      grantId: existing.grantId,
      sourceDeviceId: existing.sourceDeviceId,
      granteeAccountId: existing.granteeAccountId,
      scope: existing.scope,
      capabilities: existing.capabilities,
      transportPolicy: existing.transportPolicy,
      expiresAt: existing.expiresAt,
      revoked: true,
    });
  }

  async removeTeamAccount(accountId: string, reason?: string): Promise<VerifiedMeshState> {
    if (!this.config || !this.state) throw new Error('Not initialized');
    const acc = this.state.accounts.get(accountId);
    if (!acc || !acc.active) throw new Error(`Account ${accountId} is not active`);
    const rec = signControlRecord({
      seq: this.state.latestSeq + 1,
      prevHash: this.state.headHash,
      controlTerm: this.state.controlTerm,
      op: {
        opTag: MeshOpTag.RemoveAccount,
        payload: {
          accountId,
          membershipId: acc.membershipId,
          ...(reason ? { reason } : {}),
          removedAt: this.getClock().wallMs,
        },
      },
      signerSecret: this.config.deviceSecret,
    });
    return await this.appendControlRecordToCenter(rec);
  }

  async revokeDevice(accountId: string, deviceId: string, reason?: string): Promise<VerifiedMeshState> {
    if (!this.config || !this.state) throw new Error('Not initialized');
    const rec = signControlRecord({
      seq: this.state.latestSeq + 1,
      prevHash: this.state.headHash,
      controlTerm: this.state.controlTerm,
      op: {
        opTag: MeshOpTag.RevokeDevice,
        payload: {
          accountId,
          deviceId,
          ...(reason ? { reason } : {}),
          revokedAt: this.getClock().wallMs,
        },
      },
      signerSecret: this.config.deviceSecret,
    });
    return await this.appendControlRecordToCenter(rec);
  }

  blockPeerLocally(deviceId: string, reason?: string): void {
    this.store.blockPeerLocally(deviceId, reason);
    this.router?.disconnectPeer(deviceId, 'locally_blocked');
  }

  unblockPeerLocally(deviceId: string): void {
    this.store.unblockPeerLocally(deviceId);
  }

  async migrateExecutionOwnership(input: {
    workspaceId: string;
    sessionId: string;
    toDeviceId: string;
    continuedSessionId?: string;
  }): Promise<{ executionEpoch: number }> {
    if (!this.config || !this.state) throw new Error('Not initialized');
    const prev = this.state.executionOwners.get(`${input.workspaceId}\0${input.sessionId}`);
    const nextEpoch = prev ? prev.executionEpoch + 1 : 1;
    const rec = signControlRecord({
      seq: this.state.latestSeq + 1,
      prevHash: this.state.headHash,
      controlTerm: this.state.controlTerm,
      op: {
        opTag: MeshOpTag.TransferExecutionOwner,
        payload: {
          workspaceId: input.workspaceId,
          sessionId: input.sessionId,
          fromDeviceId: prev?.hostDeviceId ?? this.config.deviceSecret.deviceId,
          toDeviceId: input.toDeviceId,
          executionEpoch: nextEpoch,
          ...(input.continuedSessionId ? { continuedSessionId: input.continuedSessionId } : {}),
          transferredAt: this.getClock().wallMs,
        },
      },
      signerSecret: this.config.deviceSecret,
    });
    await this.appendControlRecordToCenter(rec);
    return { executionEpoch: nextEpoch };
  }

  // --- Remote Discovery, Multi-Path Calls & Unified Workspaces ---

  async resolvePeerTransport(targetDeviceId: string): Promise<{
    transportPolicy: MeshTransportPolicy;
    endpoints: PeerEndpointCandidate[];
  }> {
    try {
      const res = await this.authedCenterPost<{
        transportPolicy?: MeshTransportPolicy;
        endpoints?: PeerEndpointCandidate[];
      }>('/mesh/v1/discovery/resolve', { targetDeviceId });
      if (res.status === 200) {
        const endpoints = res.body.endpoints ?? [];
        this.store.upsertPeerEndpoints(targetDeviceId, endpoints);
        return {
          transportPolicy: res.body.transportPolicy ?? 'direct-or-relay',
          endpoints,
        };
      }
    } catch {
      // Center offline: use cached known endpoints + determine policy from local verified grants
    }
    const cached = this.store.getPeerEndpoints(targetDeviceId);
    let policy: MeshTransportPolicy = 'direct-or-relay';
    if (this.config && this.state) {
      const targetDev = this.state.devices.get(targetDeviceId);
      if (targetDev && targetDev.accountId !== this.config.accountId) {
        const grants = listAuthorizedGrantsForAccount({
          state: this.state,
          hostDeviceId: targetDeviceId,
          granteeAccountId: this.config.accountId,
          nowWallMs: this.getClock().wallMs,
        });
        if (grants.length > 0 && grants.every((g) => g.transportPolicy === 'relay-only')) {
          policy = 'relay-only';
        }
      }
    }
    return { transportPolicy: policy, endpoints: policy === 'relay-only' ? [] : cached };
  }

  async listRemoteWorkspaces(
    targetDeviceId: string,
    options?: { timeoutMs?: number }
  ): Promise<{
    hostDeviceId: string;
    machineId?: string;
    cliOnline: boolean;
    workspaces: Array<{
      workspaceId: string;
      name: string;
      slug: string;
      minimalStub?: boolean;
      sessions: Array<{ sessionId: string; title: string; status: string; updatedAt: number }>;
    }>;
  }> {
    if (!this.router) throw new Error('Mesh router not running');
    const resolved = await this.resolvePeerTransport(targetDeviceId);
    const { result } = await this.router.sendRequest<{
      hostDeviceId: string;
      machineId?: string;
      cliOnline: boolean;
      workspaces: Array<{
        workspaceId: string;
        name: string;
        slug: string;
        minimalStub?: boolean;
        sessions: Array<{ sessionId: string; title: string; status: string; updatedAt: number }>;
      }>;
    }>({
      targetDeviceId,
      method: 'mesh/list-workspaces',
      params: {},
      requestId: crypto.randomUUID(),
      transportPolicy: resolved.transportPolicy,
      ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    });
    if (typeof result.machineId === 'string' && result.machineId) {
      this.hostMachineIdCache.set(targetDeviceId, result.machineId);
    }
    return result;
  }

  async readRemoteHistory(
    targetDeviceId: string,
    workspaceId: string,
    sessionId: string
  ): Promise<{ workspaceId: string; sessionId: string; history: LocalSessionMessage[] }> {
    if (!this.router) throw new Error('Mesh router not running');
    const resolved = await this.resolvePeerTransport(targetDeviceId);
    const { result } = await this.router.sendRequest<{
      workspaceId: string;
      sessionId: string;
      history: LocalSessionMessage[];
    }>({
      targetDeviceId,
      method: 'session/history-read',
      params: { workspaceId, sessionId },
      requestId: crypto.randomUUID(),
      transportPolicy: resolved.transportPolicy,
    });
    return result;
  }

  async sendRemoteMessage(input: {
    targetDeviceId: string;
    workspaceId: string;
    sessionId: string;
    text: string;
    requestId?: string;
    executionEpoch?: number;
    onProgress?: (data: unknown, seq: number) => void;
  }): Promise<{
    result: {
      status: string;
      requestId: string;
      userTurnId: string;
      sessionId: string;
      deduplicated?: boolean;
      requireOwnerToolApproval?: boolean;
    };
    via: 'direct' | 'relay';
  }> {
    if (!this.router) throw new Error('Mesh router not running');
    const resolved = await this.resolvePeerTransport(input.targetDeviceId);
    const requestId = input.requestId ?? crypto.randomUUID();
    const ownerRec = this.state?.executionOwners.get(`${input.workspaceId}\0${input.sessionId}`);
    const executionEpoch = input.executionEpoch ?? ownerRec?.executionEpoch ?? 0;

    return await this.router.sendRequest({
      targetDeviceId: input.targetDeviceId,
      method: 'session/chat',
      params: {
        workspaceId: input.workspaceId,
        sessionId: input.sessionId,
        text: input.text,
        executionEpoch,
      },
      requestId,
      transportPolicy: resolved.transportPolicy,
      onProgress: input.onProgress,
    });
  }

  createUnifiedIpcController(): MeshUnifiedIpcController {
    return {
      getLocalDeviceId: () => this.config?.deviceSecret.deviceId ?? 'local',
      getLocalAccountId: () => this.config?.accountId ?? 'local',
      getLocalUserId: async () => {
        const info = await this.localHostAdapter.getHostInfo();
        return info.localUserId ?? null;
      },
      getUnifiedWorkspaceRoutes: async () => await this.getUnifiedWorkspaceRoutes(),
      getHostCliState: async (hostDeviceId) => {
        const localDeviceId = this.config?.deviceSecret.deviceId ?? 'local';
        if (hostDeviceId === localDeviceId) {
          const info = await this.localHostAdapter.getHostInfo();
          return {
            ok: true,
            machineId: info.machineId || null,
            cliOnline: info.cliOnline,
            ...(info.cliVersion ? { version: info.cliVersion } : {}),
            ...(info.pid !== undefined ? { pid: info.pid } : {}),
            ...(info.homeDir ? { homeDir: info.homeDir } : {}),
          };
        }
        try {
          const remote = await this.listRemoteWorkspaces(hostDeviceId);
          return {
            ok: true,
            machineId: remote.machineId ?? this.hostMachineIdCache.get(hostDeviceId) ?? `mesh-${hostDeviceId.slice(0, 12)}`,
            cliOnline: remote.cliOnline,
          };
        } catch {
          return {
            ok: false,
            machineId: this.hostMachineIdCache.get(hostDeviceId) ?? null,
            cliOnline: false,
          };
        }
      },
      openLocalDataPlane: (onFrame, onStatus) => {
        if (!this.localHostAdapter.openDataPlane) return null;
        return this.localHostAdapter.openDataPlane(onFrame, onStatus);
      },
      sendLocalSessionControl: async (request, onResponse) => {
        if (!this.localHostAdapter.sendRawSessionControl) {
          throw new Error('Local session control bridge unavailable');
        }
        return await this.localHostAdapter.sendRawSessionControl(request, onResponse);
      },
      sendLocalAutomationControl: async (request) => {
        if (!this.localHostAdapter.sendRawAutomationControl) {
          throw new Error('Local automation control bridge unavailable');
        }
        return await this.localHostAdapter.sendRawAutomationControl(request);
      },
      sendLocalMachineRpc: async (request) => {
        if (!this.localHostAdapter.sendRawMachineRpc) {
          throw new Error('Local machine RPC bridge unavailable');
        }
        return await this.localHostAdapter.sendRawMachineRpc(request);
      },
      sendLocalProjectControl: async (request) => {
        if (!this.localHostAdapter.sendRawLocalProjectControl) {
          throw new Error('Local project control bridge unavailable');
        }
        return await this.localHostAdapter.sendRawLocalProjectControl(request);
      },
      sendRemoteRpc: async <T = unknown>(input: {
        targetDeviceId: string;
        method: string;
        params: unknown;
        onProgress?: (data: unknown, seq: number) => void;
        timeoutMs?: number;
      }): Promise<T> => {
        if (!this.router) throw new Error('Mesh router not running');
        const resolved = await this.resolvePeerTransport(input.targetDeviceId);
        const { result } = await this.router.sendRequest<T>({
          targetDeviceId: input.targetDeviceId,
          method: input.method,
          params: input.params,
          requestId: crypto.randomUUID(),
          transportPolicy: resolved.transportPolicy,
          onProgress: input.onProgress,
          timeoutMs: input.timeoutMs,
        });
        return result;
      },
      onRemoteDataPlaneEvent: (listener) => {
        if (!this.router) return () => {};
        return this.router.onPeerTopic(MESH_DATA_PLANE_FRAME_TOPIC, listener);
      },
      readOfflineReplicasForDevice: async (hostDeviceId, workspaceId) =>
        await this.readOfflineReplicasForDevice(hostDeviceId, workspaceId),
      validateWebSession: (sessionId, options) =>
        this.webAuth.validateActiveSessionById(sessionId, options),
    };
  }

  async readOfflineReplicasForDevice(
    hostDeviceId: string,
    workspaceIdFilter?: string
  ): Promise<OfflineReplicaSessionView[]> {
    if (!this.config || !this.state) return [];
    const targetDev = this.state.devices.get(hostDeviceId);
    if (!targetDev || !targetDev.active) return [];

    let envelopes: WrappedSessionKeyEnvelope[] = [];
    try {
      const envRes = await this.authedCenterGet<{ envelopes?: WrappedSessionKeyEnvelope[] }>(
        '/mesh/v1/replica/envelopes'
      );
      if (envRes.status === 200 && Array.isArray(envRes.body.envelopes)) {
        envelopes = envRes.body.envelopes.filter((e) => e.senderDeviceId === hostDeviceId);
      }
    } catch {
      return [];
    }
    if (envelopes.length === 0) return [];

    const byResource = new Map<string, WrappedSessionKeyEnvelope[]>();
    for (const env of envelopes) {
      let arr = byResource.get(env.resourceId);
      if (!arr) {
        arr = [];
        byResource.set(env.resourceId, arr);
      }
      arr.push(env);
    }

    const views: OfflineReplicaSessionView[] = [];
    for (const [resourceId, resEnvs] of byResource) {
      const keysByEpoch = new Map<number, ReturnType<typeof unwrapSessionKeyEnvelope>>();
      for (const env of resEnvs) {
        try {
          const unwrapped = unwrapSessionKeyEnvelope({
            wrapped: env,
            recipientSecret: this.config.deviceSecret,
            senderSignPk: targetDev.bundle.signPk,
          });
          keysByEpoch.set(unwrapped.keyEpoch, unwrapped);
        } catch {
          // Skip undecryptable envelope
        }
      }
      if (keysByEpoch.size === 0) continue;

      try {
        const recRes = await this.authedCenterGet<{ records?: EncryptedReplicaRecord[] }>(
          `/mesh/v1/replica/records/${encodeURIComponent(resourceId)}`
        );
        if (recRes.status !== 200 || !Array.isArray(recRes.body.records)) continue;

        let latestMeta: SessionReplicaMetaCard | null = null;
        let latestMessages: LocalSessionMessage[] = [];
        for (const rec of recRes.body.records) {
          const key = keysByEpoch.get(rec.keyEpoch);
          if (!key || rec.senderDeviceId !== hostDeviceId) continue;
          if (rec.kind === 'meta-card') {
            latestMeta = openReplicaMetaCard({
              record: rec,
              sessionKey: key,
              senderSignPk: targetDev.bundle.signPk,
            });
          } else if (rec.kind === 'history-chunk') {
            const plain = openReplicaHistoryChunk({
              record: rec,
              sessionKey: key,
              senderSignPk: targetDev.bundle.signPk,
            });
            latestMessages = JSON.parse(plain.toString('utf8')) as LocalSessionMessage[];
          }
        }
        if (!latestMeta) continue;
        if (workspaceIdFilter && latestMeta.workspaceId !== workspaceIdFilter) continue;

        const attachments: OfflineReplicaSessionView['attachments'] = [];
        for (const attId of latestMeta.attachmentIds) {
          try {
            const attRes = await this.authedCenterGet<{ attachment?: EncryptedAttachmentPayload }>(
              `/mesh/v1/replica/attachments/${encodeURIComponent(resourceId)}/${encodeURIComponent(attId)}`
            );
            const att = attRes.body.attachment;
            const key = att ? keysByEpoch.get(att.keyEpoch) : undefined;
            if (attRes.status === 200 && att && key && att.senderDeviceId === hostDeviceId) {
              const bytes = openReplicaAttachment({
                payload: att,
                sessionKey: key,
                senderSignPk: targetDev.bundle.signPk,
                requireSignature: true,
              });
              attachments.push({
                attachmentId: attId,
                mimeType: att.mimeType || 'application/octet-stream',
                bytes,
              });
            }
          } catch {
            // Skip failed attachment
          }
        }

        views.push({
          resourceId,
          workspaceId: latestMeta.workspaceId,
          sessionId: latestMeta.sessionId,
          title: latestMeta.title,
          workspaceDisplayName: latestMeta.workspaceDisplayName,
          messages: latestMessages,
          attachments,
        });
      } catch {
        // Ignore single broken replica
      }
    }
    return views;
  }

  async getUnifiedWorkspaceRoutes(): Promise<UnifiedWorkspaceRoute[]> {
    const routes: UnifiedWorkspaceRoute[] = [];
    const usedSlugs = new Set<string>();
    const allocateUniqueSlug = (rawSlug: string | null | undefined, disambiguator: string): string => {
      const cleanedBase =
        (rawSlug ?? '')
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9_-]+/g, '-')
          .replace(/^-+|-+$/g, '') || 'local';
      if (!usedSlugs.has(cleanedBase)) {
        usedSlugs.add(cleanedBase);
        return cleanedBase;
      }
      const prefixed = `${disambiguator}-${cleanedBase}`
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '');
      let candidate = prefixed;
      let idx = 2;
      while (usedSlugs.has(candidate)) {
        candidate = `${prefixed}-${idx++}`;
      }
      usedSlugs.add(candidate);
      return candidate;
    };

    const localInfo = await this.localHostAdapter.getHostInfo();
    const localDeviceId = this.config?.deviceSecret.deviceId ?? 'local';
    const localDeviceName = this.config?.deviceName ?? os.hostname();

    for (const ws of localInfo.workspaces) {
      routes.push({
        logicalId: ws.workspaceId,
        realWorkspaceId: ws.workspaceId,
        hostDeviceId: localDeviceId,
        hostDeviceName: localDeviceName,
        machineId: localInfo.machineId || null,
        name: ws.name,
        slug: allocateUniqueSlug(ws.slug, 'local'),
        role: ws.role || 'owner',
        originKind: 'local',
        cliOnline: localInfo.cliOnline,
        replicaAvailable: false,
        readOnly: false,
      });
    }

    if (!this.config || !this.state) return routes;

    const remoteCandidates: Array<{
      dev: NonNullable<ReturnType<VerifiedMeshState['devices']['get']>>;
      isOwn: boolean;
      activeGrants: MeshGrant[];
    }> = [];
    for (const dev of this.state.devices.values()) {
      if (!dev.active || dev.deviceId === localDeviceId || dev.deviceClass === 'center') continue;
      const isOwn = dev.accountId === this.config.accountId;
      let activeGrants: MeshGrant[] = [];
      if (!isOwn) {
        activeGrants = listAuthorizedGrantsForAccount({
          state: this.state,
          hostDeviceId: dev.deviceId,
          granteeAccountId: this.config.accountId,
          nowWallMs: this.getClock().wallMs,
        });
        if (activeGrants.length === 0) continue;
      }
      remoteCandidates.push({ dev, isOwn, activeGrants });
    }

    // Probe remote peers concurrently with a bounded discovery timeout so offline/sleeping
    // Mesh devices can never stall `localPlatform.getSnapshot()` past the 30s boot gate.
    const REMOTE_DISCOVERY_TIMEOUT_MS = 3_500;
    const remoteResults = await Promise.all(
      remoteCandidates.map(async ({ dev, isOwn, activeGrants }) => {
        try {
          const remote = await this.listRemoteWorkspaces(dev.deviceId, {
            timeoutMs: REMOTE_DISCOVERY_TIMEOUT_MS,
          });
          const canWrite = isOwn || activeGrants.some((g) => g.capabilities.execute || g.capabilities.propose);
          return { kind: 'online' as const, dev, isOwn, canWrite, remote };
        } catch {
          const replicas = await this.readOfflineReplicasForDevice(dev.deviceId).catch(() => []);
          return { kind: 'offline' as const, dev, isOwn, replicas };
        }
      })
    );

    for (const entry of remoteResults) {
      const { dev, isOwn } = entry;
      if (entry.kind === 'online') {
        for (const ws of entry.remote.workspaces) {
          routes.push({
            logicalId: encodeLogicalMeshWorkspaceId(dev.deviceId, ws.workspaceId),
            realWorkspaceId: ws.workspaceId,
            hostDeviceId: dev.deviceId,
            hostDeviceName: isOwn ? dev.deviceName : 'Teammate Host',
            machineId: entry.remote.machineId ?? this.hostMachineIdCache.get(dev.deviceId) ?? null,
            name: isOwn ? `${ws.name} (${dev.deviceName})` : `${ws.name} (Shared)`,
            slug: allocateUniqueSlug(ws.slug, `mesh-${dev.deviceId.slice(0, 8)}`),
            role: isOwn ? 'owner' : 'shared',
            originKind: isOwn ? 'own-remote' : 'shared-with-me',
            cliOnline: entry.remote.cliOnline,
            replicaAvailable: false,
            readOnly: !entry.canWrite,
          });
        }
      } else {
        // Peer offline: surface read-only offline workspaces if K_session encrypted replicas exist
        const seenWs = new Set<string>();
        for (const rep of entry.replicas) {
          if (seenWs.has(rep.workspaceId)) continue;
          seenWs.add(rep.workspaceId);
          routes.push({
            logicalId: encodeLogicalMeshWorkspaceId(dev.deviceId, rep.workspaceId),
            realWorkspaceId: rep.workspaceId,
            hostDeviceId: dev.deviceId,
            hostDeviceName: isOwn ? dev.deviceName : 'Teammate Host',
            machineId: this.hostMachineIdCache.get(dev.deviceId) ?? null,
            name: isOwn
              ? `${rep.workspaceDisplayName} (${dev.deviceName} · Offline)`
              : `${rep.workspaceDisplayName} (Shared · Offline)`,
            slug: allocateUniqueSlug(rep.workspaceId, `mesh-${dev.deviceId.slice(0, 8)}`),
            role: isOwn ? 'owner' : 'shared',
            originKind: isOwn ? 'own-remote' : 'shared-with-me',
            cliOnline: false,
            replicaAvailable: true,
            readOnly: true,
          });
        }
      }
    }
    return routes;
  }

  async listUnifiedWorkspaces(): Promise<LoopbackWorkspaceEntry[]> {
    const routes = await this.getUnifiedWorkspaceRoutes();
    return routes.map((r) => ({
      id: r.logicalId,
      name: r.name,
      slug: r.slug,
      role: r.role,
      originKind: r.originKind,
      hostDeviceId: r.hostDeviceId,
      hostDeviceName: r.hostDeviceName,
      cliOnline: r.cliOnline,
      replicaAvailable: r.replicaAvailable,
    }));
  }

  // --- LodyNest Web Management (Default-Closed, Password + WebAuthn Passkey + HTTPS) ---

  getWebAdminSnapshot(): MeshWebAdminSnapshot & {
    urls: string[];
    bootstrapUrl: string | null;
    listenPort: number | null;
    caFingerprint: string | null;
  } {
    const snap = this.webAuth.getAdminSnapshot();
    const urls = snap.enabled ? this.getReachableWebUrls() : [];
    return {
      ...snap,
      urls,
      bootstrapUrl: urls[0] ? `${urls[0]}/bootstrap` : null,
      listenPort: this.centerServer?.listeningPort ?? this.config?.listenPort ?? null,
      caFingerprint: this.centerServer?.rootCaFingerprint?.base32 ?? this.config?.centerCaPin ?? null,
    };
  }

  async enableWeb(input?: {
    password?: string;
    passkeyOnly?: boolean;
    rpId?: string;
    rpName?: string;
  }): Promise<{
    web: ReturnType<LodyNestMeshNode['getWebAdminSnapshot']>;
    enrollUrl?: string;
    enrollTokenExpiresAt?: number;
  }> {
    const res = this.webAuth.enableWeb(input);
    // Ensure this node listens on port 8787 (if initialized as an outbound-only peer, turn on inbound HTTPS)
    if (this.config && !this.config.listenInbound) {
      this.saveConfig({ ...this.config, listenInbound: true });
      if (this.running && !this.centerServer) {
        const prevHost = this.activeListenHost;
        await this.stop();
        await this.start({ listenHost: prevHost });
      }
    } else if (this.centerServer) {
      try {
        this.centerServer.reloadTlsContext();
      } catch {
        // Ignore if cert unchanged
      }
    }
    const web = this.getWebAdminSnapshot();
    let enrollUrl: string | undefined;
    if (res.enrollToken) {
      const base = web.urls[0] ?? `https://127.0.0.1:${this.centerServer?.listeningPort ?? MESH_DEFAULT_PORT}`;
      enrollUrl = `${base}/#enroll=${encodeURIComponent(res.enrollToken.token)}`;
    }
    return {
      web,
      ...(enrollUrl ? { enrollUrl, enrollTokenExpiresAt: res.enrollToken?.expiresAt } : {}),
    };
  }

  disableWeb(): ReturnType<LodyNestMeshNode['getWebAdminSnapshot']> {
    this.webAuth.disableWeb();
    return this.getWebAdminSnapshot();
  }

  setWebPassword(password: string): ReturnType<LodyNestMeshNode['getWebAdminSnapshot']> {
    this.webAuth.setPassword(password);
    return this.getWebAdminSnapshot();
  }

  setWebAuthMode(
    mode: WebAuthMode,
    options?: { newPassword?: string }
  ): ReturnType<LodyNestMeshNode['getWebAdminSnapshot']> {
    this.webAuth.setAuthMode(mode, options);
    return this.getWebAdminSnapshot();
  }

  setWebPasskeyRpConfig(input: {
    rpId?: string | null;
    rpName?: string | null;
  }): ReturnType<LodyNestMeshNode['getWebAdminSnapshot']> {
    this.webAuth.setPasskeyRpConfig(input);
    return this.getWebAdminSnapshot();
  }

  createWebPasskeyEnrollLink(input?: {
    rpId?: string | null;
    label?: string | null;
    activatePasskeyOnly?: boolean;
    ttlMs?: number;
  }): {
    enrollUrl: string;
    token: string;
    expiresAt: number;
    rpId: string | null;
  } {
    const created = this.webAuth.createEnrollToken({
      purpose: input?.activatePasskeyOnly ? 'initial_passkey' : 'add_passkey',
      rpId: input?.rpId,
      label: input?.label,
      activatePasskeyOnly: input?.activatePasskeyOnly,
      ttlMs: input?.ttlMs,
    });
    const urls = this.getReachableWebUrls();
    const port = this.centerServer?.listeningPort ?? this.config?.listenPort ?? MESH_DEFAULT_PORT;
    const base = created.rpId
      ? port === 443
        ? `https://${created.rpId}`
        : `https://${created.rpId}:${port}`
      : urls[0] ?? `https://127.0.0.1:${port}`;
    return {
      enrollUrl: `${base}/#enroll=${encodeURIComponent(created.token)}`,
      token: created.token,
      expiresAt: created.expiresAt,
      rpId: created.rpId,
    };
  }

  revokeWebPasskey(credentialId: string): ReturnType<LodyNestMeshNode['getWebAdminSnapshot']> {
    this.webAuth.revokePasskey(credentialId);
    return this.getWebAdminSnapshot();
  }

  revokeWebSession(sessionId: string): ReturnType<LodyNestMeshNode['getWebAdminSnapshot']> {
    this.webAuth.revokeSession(sessionId);
    return this.getWebAdminSnapshot();
  }

  revokeAllWebSessions(): { revokedCount: number; web: ReturnType<LodyNestMeshNode['getWebAdminSnapshot']> } {
    const revokedCount = this.webAuth.revokeAllSessions();
    return { revokedCount, web: this.getWebAdminSnapshot() };
  }

  setWebCustomTlsCert(input: {
    certPath: string | null;
    keyPath: string | null;
  }): ReturnType<LodyNestMeshNode['getWebAdminSnapshot']> {
    if (input.certPath && !fs.existsSync(input.certPath)) {
      throw new Error(`Custom TLS certificate file not found: ${input.certPath}`);
    }
    if (input.keyPath && !fs.existsSync(input.keyPath)) {
      throw new Error(`Custom TLS private key file not found: ${input.keyPath}`);
    }
    this.webAuth.setCustomTlsCert(input);
    return this.getWebAdminSnapshot();
  }

  resetWebAuth(options?: {
    newPassword?: string;
    keepEnabled?: boolean;
  }): ReturnType<LodyNestMeshNode['getWebAdminSnapshot']> {
    this.webAuth.resetWebAuth(options);
    return this.getWebAdminSnapshot();
  }

  // --- Resource-Level `K_session` Encrypted Replicas ---

  async publishSessionReplica(input: {
    workspaceId: string;
    workspaceDisplayName: string;
    sessionId: string;
    title: string;
    messages: LocalSessionMessage[];
    attachments?: Array<{ attachmentId: string; mimeType: string; bytes: Uint8Array }>;
    rotateKey?: boolean;
  }): Promise<{ resourceId: string; keyEpoch: number; recipientCount: number }> {
    if (!this.config || !this.state) throw new Error('Not initialized');
    const resourceId = computeSessionResourceId(
      this.state.networkId,
      input.workspaceId,
      input.sessionId
    );
    let sessionKey = this.store.getLatestLocalSessionKey(resourceId);
    if (!sessionKey) {
      sessionKey = generateSessionReplicaKey({
        networkId: this.state.networkId,
        workspaceId: input.workspaceId,
        sessionId: input.sessionId,
      });
    } else if (input.rotateKey) {
      sessionKey = rotateSessionReplicaKey(sessionKey);
    }
    this.store.saveLocalSessionKey(sessionKey);

    const recipients = resolveAuthorizedReplicaRecipientDevices({
      state: this.state,
      hostDeviceId: this.config.deviceSecret.deviceId,
      workspaceId: input.workspaceId,
      sessionId: input.sessionId,
      nowWallMs: this.getClock().wallMs,
    });

    const envelopes: WrappedSessionKeyEnvelope[] = recipients.map((dev) =>
      wrapSessionKeyForDevice({
        sessionKey: sessionKey!,
        recipientDeviceId: dev.deviceId,
        recipientBundle: dev.bundle,
        senderSecret: this.config!.deviceSecret,
      })
    );
    const envRes = await this.authedCenterPost<{ ok?: boolean; error?: string }>(
      '/mesh/v1/replica/envelopes',
      { envelopes }
    );
    if (envRes.status !== 200 || !envRes.body.ok) {
      throw new Error(`Replica envelope upload failed: ${envRes.body.error ?? envRes.status}`);
    }

    const ownerRec = this.state.executionOwners.get(`${input.workspaceId}\0${input.sessionId}`);
    const metaRec = sealReplicaMetaCard({
      sessionKey,
      card: {
        workspaceId: input.workspaceId,
        workspaceDisplayName: input.workspaceDisplayName,
        sessionId: input.sessionId,
        title: input.title,
        hostDeviceId: this.config.deviceSecret.deviceId,
        executionEpoch: ownerRec?.executionEpoch ?? 0,
        updatedAt: this.getClock().wallMs,
        attachmentIds: (input.attachments ?? []).map((a) => a.attachmentId),
      },
      seq: sessionKey.keyEpoch,
      senderSecret: this.config.deviceSecret,
    });
    const metaRes = await this.authedCenterPost<{ ok?: boolean; error?: string }>(
      '/mesh/v1/replica/records',
      { record: metaRec }
    );
    if (metaRes.status !== 200 || !metaRes.body.ok) {
      throw new Error(`Replica meta-card upload failed: ${metaRes.body.error ?? metaRes.status}`);
    }

    const chunkRec = sealReplicaHistoryChunk({
      sessionKey,
      chunkBytes: Buffer.from(JSON.stringify(input.messages), 'utf8'),
      seq: sessionKey.keyEpoch,
      senderSecret: this.config.deviceSecret,
    });
    const chunkRes = await this.authedCenterPost<{ ok?: boolean; error?: string }>(
      '/mesh/v1/replica/records',
      { record: chunkRec }
    );
    if (chunkRes.status !== 200 || !chunkRes.body.ok) {
      throw new Error(`Replica history upload failed: ${chunkRes.body.error ?? chunkRes.status}`);
    }

    for (const att of input.attachments ?? []) {
      const sealedAtt = sealReplicaAttachment({
        sessionKey,
        attachmentId: att.attachmentId,
        mimeType: att.mimeType,
        bytes: att.bytes,
        senderSecret: this.config.deviceSecret,
      });
      const attRes = await this.authedCenterPost<{ ok?: boolean; error?: string }>(
        '/mesh/v1/replica/attachments',
        { attachment: sealedAtt }
      );
      if (attRes.status !== 200 || !attRes.body.ok) {
        throw new Error(`Replica attachment upload failed: ${attRes.body.error ?? attRes.status}`);
      }
    }

    return { resourceId, keyEpoch: sessionKey.keyEpoch, recipientCount: recipients.length };
  }

  /**
   * Reads and decrypts a single session's `K_session` encrypted replica even while
   * the source device is completely offline. Enforces active sender devices,
   * consistent resource owner account, and signed attachment verification.
   */
  async readSessionFromReplica(input: {
    workspaceId: string;
    sessionId: string;
    expectedOwnerAccountId?: string;
    expectedHostDeviceId?: string;
  }): Promise<{
    metaCard: SessionReplicaMetaCard;
    messages: LocalSessionMessage[];
    attachments: Map<string, Buffer>;
    sourceExecutable: boolean;
  }> {
    if (!this.config || !this.state) throw new Error('Not initialized');
    const resourceId = computeSessionResourceId(
      this.state.networkId,
      input.workspaceId,
      input.sessionId
    );
    const envRes = await this.authedCenterGet<{ envelopes?: WrappedSessionKeyEnvelope[] }>(
      '/mesh/v1/replica/envelopes',
      `resourceId=${encodeURIComponent(resourceId)}`
    );
    if (envRes.status !== 200 || !envRes.body.envelopes || envRes.body.envelopes.length === 0) {
      throw new Error('No authorized K_session envelope found for this session');
    }

    const keysByEpoch = new Map<
      number,
      { key: ReturnType<typeof unwrapSessionKeyEnvelope>; ownerAccountId: string }
    >();
    let pinnedOwnerAccountId = input.expectedOwnerAccountId ?? null;
    for (const env of envRes.body.envelopes) {
      const senderDev = this.state.devices.get(env.senderDeviceId);
      if (!senderDev || !senderDev.active) continue;
      if (input.expectedHostDeviceId && senderDev.deviceId !== input.expectedHostDeviceId) continue;
      if (pinnedOwnerAccountId && senderDev.accountId !== pinnedOwnerAccountId) continue;
      const unwrapped = unwrapSessionKeyEnvelope({
        wrapped: env,
        recipientSecret: this.config.deviceSecret,
        senderSignPk: senderDev.bundle.signPk,
      });
      if (!pinnedOwnerAccountId) pinnedOwnerAccountId = senderDev.accountId;
      keysByEpoch.set(unwrapped.keyEpoch, { key: unwrapped, ownerAccountId: senderDev.accountId });
    }
    if (keysByEpoch.size === 0 || !pinnedOwnerAccountId) {
      throw new Error('No active owner-signed K_session envelope found for this session');
    }

    const recRes = await this.authedCenterGet<{ records?: EncryptedReplicaRecord[]; error?: string }>(
      `/mesh/v1/replica/records/${encodeURIComponent(resourceId)}`
    );
    if (recRes.status !== 200 || !recRes.body.records) {
      throw new Error(`Replica read refused: ${recRes.body.error ?? recRes.status}`);
    }

    let latestMeta: SessionReplicaMetaCard | null = null;
    let latestMessages: LocalSessionMessage[] = [];
    for (const rec of recRes.body.records) {
      const entry = keysByEpoch.get(rec.keyEpoch);
      const senderDev = this.state.devices.get(rec.senderDeviceId);
      if (!entry || !senderDev || !senderDev.active || senderDev.accountId !== entry.ownerAccountId) {
        continue;
      }
      if (input.expectedHostDeviceId && senderDev.deviceId !== input.expectedHostDeviceId) {
        continue;
      }
      if (rec.kind === 'meta-card') {
        const card = openReplicaMetaCard({
          record: rec,
          sessionKey: entry.key,
          senderSignPk: senderDev.bundle.signPk,
        });
        const cardHostDev = this.state.devices.get(card.hostDeviceId);
        if (!cardHostDev || cardHostDev.accountId !== entry.ownerAccountId) continue;
        latestMeta = card;
      } else if (rec.kind === 'history-chunk') {
        const plain = openReplicaHistoryChunk({
          record: rec,
          sessionKey: entry.key,
          senderSignPk: senderDev.bundle.signPk,
        });
        latestMessages = JSON.parse(plain.toString('utf8')) as LocalSessionMessage[];
      }
    }

    if (!latestMeta) {
      throw new Error('Could not decrypt any authorized meta-card for this session');
    }

    const attachments = new Map<string, Buffer>();
    for (const attId of latestMeta.attachmentIds) {
      const attRes = await this.authedCenterGet<{ attachment?: EncryptedAttachmentPayload }>(
        `/mesh/v1/replica/attachments/${encodeURIComponent(resourceId)}/${encodeURIComponent(attId)}`
      );
      if (attRes.status === 200 && attRes.body.attachment) {
        const att = attRes.body.attachment;
        const entry = keysByEpoch.get(att.keyEpoch);
        const attSenderDev = att.senderDeviceId ? this.state.devices.get(att.senderDeviceId) : null;
        if (
          entry &&
          attSenderDev &&
          attSenderDev.active &&
          attSenderDev.accountId === entry.ownerAccountId
        ) {
          attachments.set(
            attId,
            openReplicaAttachment({
              payload: att,
              sessionKey: entry.key,
              senderSignPk: attSenderDev.bundle.signPk,
              requireSignature: true,
            })
          );
        }
      }
    }

    return {
      metaCard: latestMeta,
      messages: latestMessages,
      attachments,
      sourceExecutable: this.router?.getActivePathKind(latestMeta.hostDeviceId) !== 'none',
    };
  }

  // --- Backup & Failover Promotion (`recovery-readonly` -> Reconcile -> `controlTerm + 1`) ---

  async exportTeamCenterBackup(): Promise<{
    version: 1;
    exportedAt: number;
    networkId: string;
    controlTerm: number;
    latestSeq: number;
    controlLog: SignedControlRecord[];
    teamAccounts: unknown[];
  }> {
    const res = await this.authedCenterPost<{
      version: 1;
      exportedAt: number;
      networkId: string;
      controlTerm: number;
      latestSeq: number;
      controlLog: SignedControlRecord[];
      teamAccounts: unknown[];
    }>('/mesh/v1/team/backup/export', {});
    if (res.status !== 200) {
      throw new Error(`Backup export failed (HTTP ${res.status})`);
    }
    return res.body;
  }

  /**
   * Owner signs `RotateCenterTerm(T+1)` after reconciling backup + peer logs,
   * promoting a Standby or Recovery-Readonly Center to Primary without regressing revocations.
   */
  async promoteRecoveryCenter(input: {
    targetCenterOrigin: string;
    targetCenterDeviceId: string;
    targetCenterPublicKey: string;
    backupLog: SignedControlRecord[];
    peerLogs: SignedControlRecord[][];
    targetCaCertPem?: string;
  }): Promise<{ controlTerm: number; latestSeq: number }> {
    if (!this.config || !this.state) throw new Error('Not initialized');
    const reconciled = reconcileRecoveryLog({
      backupRecords: input.backupLog,
      peerLogs: input.peerLogs,
    });
    const nextTerm = reconciled.mergedState.controlTerm + 1;
    const rotateRecord = signControlRecord({
      seq: reconciled.mergedRecords.length,
      prevHash: reconciled.mergedRecords[reconciled.mergedRecords.length - 1]!.recordHash,
      controlTerm: nextTerm,
      op: {
        opTag: MeshOpTag.RotateCenterTerm,
        payload: {
          newControlTerm: nextTerm,
          newCenterDeviceId: input.targetCenterDeviceId,
          newCenterPublicKey: input.targetCenterPublicKey,
          newCenterEndpoints: [input.targetCenterOrigin],
          minCommitSeq: reconciled.mergedState.latestSeq,
          reassertedRevokedDeviceIds: reconciled.allRevokedDeviceIds,
          reassertedRemovedMembershipIds: reconciled.allRemovedMembershipIds,
          reassertedRevokedGrantIds: reconciled.allRevokedGrantIds,
          rotatedAt: this.getClock().wallMs,
        },
      },
      signerSecret: this.config.deviceSecret,
    });

    const promoteRawBody = JSON.stringify({ peerLogs: input.peerLogs, rotateRecord });
    const promoteHeaders = buildDeviceHttpAuthHeaders({
      networkId: this.config.networkId,
      method: 'POST',
      pathname: '/mesh/v1/team/failover/promote',
      search: '',
      bodyBytes: promoteRawBody,
      deviceSecret: this.config.deviceSecret,
      timestampMs: this.getClock().wallMs,
    });
    const res = await pinnedHttpsJson<{
      ok?: boolean;
      controlTerm?: number;
      latestSeq?: number;
      error?: string;
    }>({
      origin: input.targetCenterOrigin,
      pathname: '/mesh/v1/team/failover/promote',
      method: 'POST',
      headers: promoteHeaders,
      rawBody: promoteRawBody,
      caCertPem: input.targetCaCertPem,
    });
    if (res.status !== 200 || !res.body.ok) {
      throw new Error(`Failover promote failed: ${res.body.error ?? res.status}`);
    }
    return { controlTerm: res.body.controlTerm!, latestSeq: res.body.latestSeq! };
  }
}
