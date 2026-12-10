import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import tls from 'node:tls';
import type { Duplex } from 'node:stream';
import {
  computeDeviceId,
  createHighWaterMark,
  createSpake2Peer,
  encodeCanonicalCbor,
  hashAccountPassword,
  listAuthorizedGrantsForAccount,
  MESH_DEFAULT_PORT,
  MeshOpTag,
  reconcileRecoveryLog,
  sealAead,
  sealToDevicePublicBundle,
  sha256Hex,
  ShortCodeAttemptGuard,
  signControlRecordAsCenter,
  signPrimaryFreshnessLease,
  verifyAccountPassword,
  verifyControlLog,
  verifyDevicePossessionProof,
  verifyDomainMessage,
  verifySignedInviteOffer,
  type AeadBox,
  type DevicePublicKeyBundle,
  type DeviceSecretKeyBundle,
  type EncryptedAttachmentPayload,
  type EncryptedReplicaRecord,
  type SignedControlRecord,
  type SignedInviteOffer,
  type VerifiedMeshState,
  type WrappedSessionKeyEnvelope,
} from '../../mesh-core/src/index.ts';
import {
  DEFAULT_MESH_CONNECTION_ADDRESSES,
  isInboundConnectionAllowed,
  isValidMeshEndpointUrl,
  MeshDirectPeerServer,
  MeshRelayServer,
  normalizePersistedConnectionAddressConfig,
  resolveMeshConnectionPlan,
  type MeshConnectionAddressConfig,
  type MeshFrameLink,
  type PeerEndpointCandidate,
} from '../../mesh-transport/src/index.ts';
import {
  computeCertSpkiFingerprint,
  generateAppleMobileConfig,
  generatePrivateRootCa,
  generateServerLeafCert,
  type CaFingerprint,
} from '../../pki/src/index.ts';
import { discoverLocalNetworkEndpoints } from '../../server/src/network.ts';
import type { MeshSqliteStore, WebSessionRow } from './storage.ts';
import {
  buildSessionClearCookieHeader,
  MeshWebAuthError,
  MeshWebAuthService,
  validateSameOriginRequest,
} from './web-auth.ts';
import {
  buildMeshWebCspHeader,
  renderMeshWebBootstrapHtml,
  renderMeshWebLoginCss,
  renderMeshWebLoginHtml,
  renderMeshWebLoginJs,
} from './web-login-page.ts';

export interface MeshWebBridgeHandler {
  handleUpgrade(
    req: http.IncomingMessage,
    socket: Duplex,
    head: Buffer,
    session: WebSessionRow
  ): void;
  handleResourceRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    session: WebSessionRow
  ): Promise<void>;
  disconnectSessions(sessionIds: readonly string[], reason: string): void;
  closeAll(): void;
}

export type CenterServerRole = 'primary' | 'standby' | 'recovery-readonly';

const DEVICE_HTTP_AUTH_DOMAIN = 'lodynest-mesh/http-device-auth/v1\0';
const TEAM_LOGIN_CHALLENGE_DOMAIN = 'lodynest-mesh/team-login/v1\0';
const MAX_BODY_BYTES = 24 * 1024 * 1024;
const MAX_AUTH_NONCE_CACHE = 8192;
const LOGIN_RATE_LIMIT_WINDOW_MS = 5 * 60 * 1000;
const LOGIN_RATE_LIMIT_MAX_FAILURES = 10;

const STATIC_MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.map': 'application/json; charset=utf-8',
};

function timingSafeHexEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

interface PairingRendezvousSlot {
  lookupId: string;
  requestBox?: AeadBox;
  approvalBox?: AeadBox;
  expiresAt: number;
}

interface ActiveLanSpakeChallenge {
  peerId: string;
  deviceName: string;
  deviceClass: 'personal' | 'headless-host';
  bundle: DevicePublicKeyBundle;
  proof: { signProof: string; transportProof: string };
  sharedKey: Buffer;
  initiatorConfirm: string;
  verifyPeerConfirm: (peerConfirm: string) => boolean;
  expiresAt: number;
}

interface ActiveLanShortCodeSession {
  pairSessionId: string;
  shortCode: string;
  accountId?: string;
  guard: ShortCodeAttemptGuard;
  expiresAt: number;
  challenges: Map<string, ActiveLanSpakeChallenge>;
  pendingPeer?: {
    peerId: string;
    deviceName: string;
    deviceClass: 'personal' | 'headless-host';
    bundle: DevicePublicKeyBundle;
    proof: { signProof: string; transportProof: string };
    sharedKey: Buffer;
    approved: boolean;
    approvalPayload?: Record<string, unknown>;
  };
}

function readRawBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        req.destroy();
        reject(new Error('Request body exceeds limit'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function parseJsonBuffer<T = Record<string, unknown>>(buf: Buffer): T {
  const text = buf.toString('utf8');
  try {
    return (text ? JSON.parse(text) : {}) as T;
  } catch {
    throw new Error('Invalid JSON request body');
  }
}

function writeJson(res: http.ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(text);
}

export function buildDeviceHttpAuthHeaders(input: {
  networkId: string;
  method: string;
  pathname: string;
  search?: string;
  bodyBytes?: Uint8Array | string;
  deviceSecret: DeviceSecretKeyBundle;
  timestampMs?: number;
  nonce?: string;
}): Record<string, string> {
  const ts = input.timestampMs ?? Date.now();
  const nonce = input.nonce ?? crypto.randomBytes(16).toString('hex');
  const search = input.search ?? '';
  const bodySha256 = sha256Hex(input.bodyBytes ?? '');
  const body = encodeCanonicalCbor({
    bodySha256,
    deviceId: input.deviceSecret.deviceId,
    method: input.method.toUpperCase(),
    networkId: input.networkId,
    nonce,
    pathname: input.pathname,
    search,
    ts,
  });
  const sig = crypto
    .sign(
      null,
      Buffer.concat([Buffer.from(DEVICE_HTTP_AUTH_DOMAIN, 'utf8'), Buffer.from(body)]),
      crypto.createPrivateKey({
        key: Buffer.from(input.deviceSecret.signSkPkcs8, 'base64url'),
        format: 'der',
        type: 'pkcs8',
      })
    )
    .toString('base64url');
  return {
    'x-mesh-device-id': input.deviceSecret.deviceId,
    'x-mesh-timestamp': String(ts),
    'x-mesh-nonce': nonce,
    'x-mesh-body-sha256': bodySha256,
    'x-mesh-signature': sig,
  };
}

export function computeLanStatusToken(sharedKey: Uint8Array, pairSessionId: string): string {
  return crypto
    .createHmac('sha256', Buffer.from(sharedKey))
    .update(`lan-status:${pairSessionId}`)
    .digest('base64url');
}

export interface MeshCenterServerOptions {
  dataDir: string;
  store: MeshSqliteStore;
  centerSecret: DeviceSecretKeyBundle;
  /** Optional local peer device secret when this node ALSO serves `/mesh/v1/peer` on the same 8787 port. */
  peerSecret?: DeviceSecretKeyBundle;
  role: CenterServerRole;
  port?: number;
  listenHost?: string;
  /** True in personal lightweight mode when 8787 conflict may fall back to an ephemeral port; false in team mode. */
  allowPortFallback?: boolean;
  /** Optional pre-built Mesh Web SPA directory served at `/` ONLY when `webAuth.isWebEnabled()` is true. */
  webDistDir?: string;
  /** Optional LodyNest Web auth/Passkey service (default-closed: Web is disabled unless explicitly enabled). */
  webAuth?: MeshWebAuthService;
  /** Optional authenticated WebSocket + resource bridge for LodyNest Web. */
  webBridge?: MeshWebBridgeHandler;
  /** Per-device connection address & inbound scope policy (defaults to LAN-only). */
  connectionAddresses?: MeshConnectionAddressConfig;
  /** Optional deterministic remote IP extractor for integration testing inbound scope rules. */
  resolveRemoteAddress?: (req: http.IncomingMessage) => string | undefined;
  /** Optional wall-clock override for deterministic testing. */
  getNowWallMs?: () => number;
  onDirectPeerConnected?: (link: MeshFrameLink) => void;
  onControlStateUpdated?: (state: VerifiedMeshState) => void;
  onDeviceRevokedOrSuspended?: (deviceId: string, reason: string) => void;
}

/**
 * Single-port (`8787` default) HTTPS + WSS multiplexed LodyNest Mesh server.
 *
 * Serves:
 * - `/mesh/v1/info`, `/mesh/v1/control/*`, `/mesh/v1/freshness` (Primary-only lease)
 * - `/mesh/v1/discovery/*` (grant-filtered minimal disclosure)
 * - `/mesh/v1/pair/*` (blind 128-bit rendezvous + LAN SPAKE2 short-code exchange)
 * - `/mesh/v1/team/*` (self-contained SQLite Team Auth, Invites, Approvals, Directory, Audit, Backup & Failover)
 * - `/mesh/v1/replica/*` (`K_session` resource-level encrypted replica storage)
 * - `UPGRADE /mesh/v1/peer` (mutual Ed25519 duplex peer links on the SAME port 8787)
 * - `UPGRADE /mesh/v1/relay` (blind E2EE WSS relay on the SAME port 8787)
 * - Optional `/` static Web SPA browser gateway
 */
export class MeshCenterServer {
  private readonly options: MeshCenterServerOptions;
  private readonly store: MeshSqliteStore;
  private role: CenterServerRole;
  private server: https.Server | null = null;
  private readonly activeSockets = new Set<import('node:stream').Duplex>();
  private port = MESH_DEFAULT_PORT;
  private caCertPem = '';
  private caFingerprint: CaFingerprint | null = null;
  private leafCertSha256Hex = '';
  private verifiedState: VerifiedMeshState | null = null;
  private directPeerServer: MeshDirectPeerServer | null = null;
  private relayServer: MeshRelayServer | null = null;
  private readonly pairSlots = new Map<string, PairingRendezvousSlot>();
  private readonly lanShortCodeSessions = new Map<string, ActiveLanShortCodeSession>();
  private readonly seenAuthNonces = new Map<string, number>();
  private readonly loginChallenges = new Map<string, { expiresAt: number }>();
  private readonly loginFailures = new Map<string, { count: number; resetAt: number }>();
  private readonly now: () => number;
  private connectionAddresses: MeshConnectionAddressConfig;
  private leafCertPem = '';
  private webBridge: MeshWebBridgeHandler | null = null;
  private defaultSecureContext: tls.SecureContext | null = null;
  private customSecureContext: tls.SecureContext | null = null;
  private customCertDnsPatterns: string[] = [];

  constructor(options: MeshCenterServerOptions) {
    this.options = options;
    this.store = options.store;
    this.role = options.role;
    this.now = options.getNowWallMs ?? (() => Date.now());
    this.webBridge = options.webBridge ?? null;
    this.connectionAddresses = normalizePersistedConnectionAddressConfig(
      options.connectionAddresses ?? DEFAULT_MESH_CONNECTION_ADDRESSES,
      options.port ?? MESH_DEFAULT_PORT
    );
    this.reloadVerifiedState();
  }

  setWebBridge(bridge: MeshWebBridgeHandler | null): void {
    this.webBridge = bridge;
  }

  get currentRole(): CenterServerRole {
    return this.role;
  }

  get listeningPort(): number {
    return this.port;
  }

  get rootCaCertPem(): string {
    return this.caCertPem;
  }

  get rootCaFingerprint(): CaFingerprint | null {
    return this.caFingerprint;
  }

  get currentState(): VerifiedMeshState | null {
    return this.verifiedState;
  }

  get relay(): MeshRelayServer | null {
    return this.relayServer;
  }

  get currentConnectionAddresses(): MeshConnectionAddressConfig {
    return this.connectionAddresses;
  }

  get currentLeafCertPem(): string {
    return this.leafCertPem;
  }

  setConnectionAddresses(config: MeshConnectionAddressConfig): void {
    this.connectionAddresses = normalizePersistedConnectionAddressConfig(config, this.port);
  }

  private checkInboundAccess(req: http.IncomingMessage): {
    allowed: boolean;
    scope: string;
    reason?: string;
  } {
    const remoteAddress = this.options.resolveRemoteAddress
      ? this.options.resolveRemoteAddress(req)
      : req.socket.remoteAddress;
    const rawHost = Array.isArray(req.headers.host) ? req.headers.host[0] : req.headers.host;
    return isInboundConnectionAllowed({
      remoteAddress,
      requestHost: rawHost,
      config: this.connectionAddresses,
      defaultPort: this.port,
    });
  }

  reloadVerifiedState(): VerifiedMeshState | null {
    const records = this.store.getControlLog();
    if (records.length === 0) {
      this.verifiedState = null;
      return null;
    }
    const networkId = this.verifiedState?.networkId ?? records[0]?.recordHash ?? null;
    const existingHw = networkId ? this.store.getHighWaterMark(networkId) : null;
    const state = verifyControlLog(records, existingHw ?? undefined);
    this.verifiedState = state;
    this.store.saveHighWaterMark(createHighWaterMark(state));
    this.ensureUpgradeServers(state);
    return state;
  }

  private ensureUpgradeServers(state: VerifiedMeshState): void {
    const resolveActiveBundle = (deviceId: string): DevicePublicKeyBundle | null => {
      const cur = this.verifiedState;
      if (!cur) return null;
      const dev = cur.devices.get(deviceId);
      if (!dev || !dev.active) return null;
      const acc = cur.accounts.get(dev.accountId);
      if (!acc || !acc.active || acc.membershipId !== dev.membershipId) return null;
      const teamRow = this.store.getTeamAccountById(acc.accountId);
      if (teamRow && teamRow.status !== 'active') return null;
      return dev.bundle;
    };

    if (!this.relayServer) {
      this.relayServer = new MeshRelayServer({
        networkId: state.networkId,
        resolvePeerBundle: resolveActiveBundle,
        getServerCertSha256Hex: () => this.leafCertSha256Hex,
      });
    }
    if (!this.directPeerServer && this.options.peerSecret) {
      this.directPeerServer = new MeshDirectPeerServer({
        networkId: state.networkId,
        localSecret: this.options.peerSecret,
        getServerCertSha256Hex: () => this.leafCertSha256Hex,
        resolvePeerBundle: resolveActiveBundle,
        onPeerConnected: (link) => this.options.onDirectPeerConnected?.(link),
      });
    }
  }

  private ensurePki(port: number): {
    caCertPem: string;
    leafCertPem: string;
    leafKeyPem: string;
    fullchainPem: string;
    caFingerprint: CaFingerprint;
    leafCertSha256Hex: string;
  } {
    const pkiDir = path.join(this.options.dataDir, 'mesh-pki');
    fs.mkdirSync(pkiDir, { recursive: true, mode: 0o700 });
    const caKeyPath = path.join(pkiDir, 'ca.key');
    const caCertPath = path.join(pkiDir, 'ca.crt');
    const leafKeyPath = path.join(pkiDir, 'leaf.key');
    const fullchainPath = path.join(pkiDir, 'fullchain.pem');

    let caKeyPem: string;
    let caCertPem: string;
    if (fs.existsSync(caKeyPath) && fs.existsSync(caCertPath)) {
      caKeyPem = fs.readFileSync(caKeyPath, 'utf8');
      caCertPem = fs.readFileSync(caCertPath, 'utf8');
    } else {
      const ca = generatePrivateRootCa({ commonName: 'LodyNest Mesh Root CA' });
      caKeyPem = ca.keyPem;
      caCertPem = ca.certPem;
      fs.writeFileSync(caKeyPath, caKeyPem, { encoding: 'utf8', mode: 0o600 });
      fs.writeFileSync(caCertPath, caCertPem, 'utf8');
    }

    const discovered = discoverLocalNetworkEndpoints({
      port,
      detectTailscale: false,
    });
    const plan = resolveMeshConnectionPlan({
      config: this.connectionAddresses,
      listenPort: port,
      listenHost: this.options.listenHost ?? '0.0.0.0',
      discoveredLanIpv4s: discovered.lanIpv4s,
    });
    const webCfg = this.options.webAuth?.getConfig();
    const extraDns = webCfg?.passkeyRpId ? [webCfg.passkeyRpId] : [];
    const commonName = webCfg?.passkeyRpId ?? plan.endpoints[0]?.host ?? '127.0.0.1';
    const leaf = generateServerLeafCert({
      caCertPem,
      caKeyPem,
      commonName,
      ips: Array.from(new Set(['127.0.0.1', ...plan.sanIps])),
      dnsNames: Array.from(new Set(['localhost', ...plan.sanDns, ...extraDns])),
    });
    fs.writeFileSync(leafKeyPath, leaf.keyPem, { encoding: 'utf8', mode: 0o600 });
    fs.writeFileSync(fullchainPath, leaf.fullchainPem, 'utf8');

    const x509 = new crypto.X509Certificate(leaf.certPem);
    const leafCertSha256Hex = crypto.createHash('sha256').update(x509.raw).digest('hex');

    // Load optional custom TLS cert/key strictly for matching Web SNI hostnames
    // so Mesh peers connecting via Private Root CA / SPKI pin NEVER break!
    let customCertPem: string | undefined;
    let customKeyPem: string | undefined;
    const customDnsPatterns: string[] = [];
    const customCertPath = webCfg?.customTlsCertPath;
    const customKeyPath = webCfg?.customTlsKeyPath;
    if (customCertPath && customKeyPath && fs.existsSync(customCertPath) && fs.existsSync(customKeyPath)) {
      const cPem = fs.readFileSync(customCertPath, 'utf8');
      const kPem = fs.readFileSync(customKeyPath, 'utf8');
      const customX509 = new crypto.X509Certificate(cPem);
      // Extract DNS SANs (and CN fallback) for SNI matching
      if (customX509.subjectAltName) {
        for (const entry of customX509.subjectAltName.split(',')) {
          const trimmed = entry.trim();
          if (trimmed.startsWith('DNS:')) {
            const dnsVal = trimmed.slice(4).trim().toLowerCase();
            if (dnsVal) customDnsPatterns.push(dnsVal);
          }
        }
      }
      if (customDnsPatterns.length === 0 && customX509.subject) {
        const cnMatch = customX509.subject.match(/CN=([^\n,]+)/);
        if (cnMatch?.[1]) {
          customDnsPatterns.push(cnMatch[1].trim().toLowerCase());
        }
      }
      if (webCfg?.passkeyRpId && !customDnsPatterns.includes(webCfg.passkeyRpId.toLowerCase())) {
        // Also allow configured passkeyRpId if custom cert matches it via wildcard or direct SAN
      }
      customCertPem = cPem;
      customKeyPem = kPem;
    }

    return {
      caCertPem,
      leafCertPem: leaf.certPem,
      leafKeyPem: leaf.keyPem,
      fullchainPem: leaf.fullchainPem,
      caFingerprint: computeCertSpkiFingerprint(caCertPem),
      leafCertSha256Hex,
      customCertPem,
      customKeyPem,
      customDnsPatterns,
    };
  }

  private matchesCustomCertSni(servername: string): boolean {
    if (!this.customSecureContext || this.customCertDnsPatterns.length === 0) return false;
    const host = servername.trim().toLowerCase();
    if (!host) return false;
    for (const pattern of this.customCertDnsPatterns) {
      if (pattern === host) return true;
      if (pattern.startsWith('*.')) {
        const suffix = pattern.slice(1); // `.example.com`
        if (host.endsWith(suffix) && host.indexOf('.') === host.length - suffix.length) {
          return true;
        }
      }
    }
    return false;
  }

  private applyPkiSecureContexts(pki: ReturnType<MeshCenterServer['ensurePki']>): void {
    this.caCertPem = pki.caCertPem;
    this.leafCertPem = pki.leafCertPem;
    this.caFingerprint = pki.caFingerprint;
    this.leafCertSha256Hex = pki.leafCertSha256Hex;
    this.defaultSecureContext = tls.createSecureContext({
      key: pki.leafKeyPem,
      cert: pki.fullchainPem,
      minVersion: 'TLSv1.2',
    });
    if (pki.customCertPem && pki.customKeyPem) {
      this.customSecureContext = tls.createSecureContext({
        key: pki.customKeyPem,
        cert: pki.customCertPem,
        minVersion: 'TLSv1.2',
      });
      this.customCertDnsPatterns = pki.customDnsPatterns;
    } else {
      this.customSecureContext = null;
      this.customCertDnsPatterns = [];
    }
  }

  /** Hot-reloads TLS cert/key (e.g. after updating custom cert paths or Passkey RP ID) without dropping the socket. */
  reloadTlsContext(): void {
    const pki = this.ensurePki(this.port);
    this.applyPkiSecureContexts(pki);
    if (this.server && typeof this.server.setSecureContext === 'function') {
      this.server.setSecureContext({
        key: pki.leafKeyPem,
        cert: pki.fullchainPem,
      });
    }
  }

  async start(): Promise<{ port: number; origin: string; caFingerprint: CaFingerprint }> {
    if (this.server) {
      return {
        port: this.port,
        origin: `https://127.0.0.1:${this.port}`,
        caFingerprint: this.caFingerprint!,
      };
    }

    const desiredPort = this.options.port ?? MESH_DEFAULT_PORT;
    const listenHost = this.options.listenHost ?? '0.0.0.0';
    const pki = this.ensurePki(desiredPort);
    this.applyPkiSecureContexts(pki);

    const server = https.createServer(
      {
        key: pki.leafKeyPem,
        cert: pki.fullchainPem,
        minVersion: 'TLSv1.2',
        SNICallback: (servername, cb) => {
          if (this.customSecureContext && this.matchesCustomCertSni(servername)) {
            cb(null, this.customSecureContext);
            return;
          }
          cb(null, this.defaultSecureContext ?? undefined);
        },
      },
      (req, res) => {
        void this.handleHttp(req, res).catch((err) => {
          if (!res.headersSent) {
            writeJson(res, 500, {
              error: 'internal_error',
              message: err instanceof Error ? err.message : String(err),
            });
          }
        });
      }
    );

    server.on('connection', (sock) => {
      this.activeSockets.add(sock);
      sock.once('close', () => this.activeSockets.delete(sock));
    });

    server.on('upgrade', (req, socket, head) => {
      const access = this.checkInboundAccess(req);
      if (!access.allowed) {
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
      const pathname = new URL(req.url ?? '/', 'https://localhost').pathname;
      if (pathname === '/mesh/v1/relay' && this.relayServer) {
        this.relayServer.handleUpgrade(req, socket, head);
        return;
      }
      if (pathname === '/mesh/v1/peer' && this.directPeerServer) {
        this.directPeerServer.handleUpgrade(req, socket, head);
        return;
      }
      if (pathname === '/web/v1/bridge') {
        const webAuth = this.options.webAuth;
        if (!webAuth?.isWebEnabled() || !this.webBridge) {
          socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
          socket.destroy();
          return;
        }
        const originCheck = validateSameOriginRequest(req);
        if (!originCheck.ok) {
          socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
          socket.destroy();
          return;
        }
        const session = webAuth.authenticateCookie(req.headers.cookie);
        if (!session) {
          socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
          socket.destroy();
          return;
        }
        this.webBridge.handleUpgrade(req, socket, head, session);
        return;
      }
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
    });

    const boundPort = await new Promise<number>((resolve, reject) => {
      const onErr = (err: NodeJS.ErrnoException) => {
        if (err.code === 'EADDRINUSE' && this.options.allowPortFallback && desiredPort !== 0) {
          server.off('error', onErr);
          server.once('error', reject);
          server.listen(0, listenHost, () => {
            const addr = server.address() as net.AddressInfo;
            resolve(addr.port);
          });
          return;
        }
        reject(err);
      };
      server.once('error', onErr);
      server.listen(desiredPort, listenHost, () => {
        server.off('error', onErr);
        const addr = server.address() as net.AddressInfo;
        resolve(addr.port);
      });
    });

    this.server = server;
    this.port = boundPort;
    return {
      port: boundPort,
      origin: `https://127.0.0.1:${boundPort}`,
      caFingerprint: pki.caFingerprint,
    };
  }

  async stop(): Promise<void> {
    this.webBridge?.closeAll();
    this.relayServer?.closeAll();
    this.lanShortCodeSessions.clear();
    this.pairSlots.clear();
    if (!this.server) return;
    const srv = this.server;
    this.server = null;
    for (const sock of this.activeSockets) {
      sock.destroy();
    }
    this.activeSockets.clear();
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }

  /** Registers an active LAN short-code session (opened while user views short code). */
  registerLanShortCodeSession(input: {
    pairSessionId: string;
    shortCode: string;
    accountId?: string;
    ttlMs?: number;
  }): void {
    this.lanShortCodeSessions.set(input.pairSessionId, {
      pairSessionId: input.pairSessionId,
      shortCode: input.shortCode,
      ...(input.accountId ? { accountId: input.accountId } : {}),
      guard: new ShortCodeAttemptGuard(3),
      expiresAt: Date.now() + (input.ttlMs ?? 180_000),
      challenges: new Map(),
    });
  }

  closeLanShortCodeSession(pairSessionId: string): void {
    this.lanShortCodeSessions.delete(pairSessionId);
  }

  getLanShortCodePendingPeer(pairSessionId: string) {
    return this.lanShortCodeSessions.get(pairSessionId)?.pendingPeer ?? null;
  }

  approveLanShortCodePeer(pairSessionId: string, approvalPayload: Record<string, unknown>): boolean {
    const sess = this.lanShortCodeSessions.get(pairSessionId);
    if (!sess?.pendingPeer) return false;
    sess.pendingPeer.approved = true;
    sess.pendingPeer.approvalPayload = approvalPayload;
    return true;
  }

  private authenticateDeviceRequest(
    req: http.IncomingMessage,
    pathname: string,
    search: string,
    rawBody: Buffer
  ): { deviceId: string; accountId: string; role: 'owner' | 'admin' | 'member' } | null {
    const state = this.verifiedState;
    if (!state) return null;
    const deviceId = String(req.headers['x-mesh-device-id'] ?? '');
    const tsRaw = String(req.headers['x-mesh-timestamp'] ?? '');
    const nonce = String(req.headers['x-mesh-nonce'] ?? '');
    const bodySha256Header = String(req.headers['x-mesh-body-sha256'] ?? '');
    const sig = String(req.headers['x-mesh-signature'] ?? '');
    const ts = Number(tsRaw);
    if (!deviceId || !sig || !nonce || nonce.length < 16 || nonce.length > 128 || !Number.isFinite(ts)) {
      return null;
    }
    const nowMs = this.now();
    if (Math.abs(nowMs - ts) > 120_000) return null;

    const actualBodySha256 = sha256Hex(rawBody);
    if (!timingSafeHexEqual(bodySha256Header, actualBodySha256)) {
      return null;
    }

    const dev = state.devices.get(deviceId);
    if (!dev || !dev.active) return null;
    const acc = state.accounts.get(dev.accountId);
    if (!acc || !acc.active || acc.membershipId !== dev.membershipId) return null;
    const teamRow = this.store.getTeamAccountById(acc.accountId);
    if (teamRow && teamRow.status !== 'active') return null;

    const body = encodeCanonicalCbor({
      bodySha256: actualBodySha256,
      deviceId,
      method: (req.method ?? 'GET').toUpperCase(),
      networkId: state.networkId,
      nonce,
      pathname,
      search,
      ts,
    });
    if (!verifyDomainMessage(DEVICE_HTTP_AUTH_DOMAIN, body, sig, dev.bundle.signPk)) {
      return null;
    }

    // Enforce nonce uniqueness within the 150s replay window.
    const replayKey = `${deviceId}:${nonce}`;
    if (this.seenAuthNonces.has(replayKey)) {
      return null;
    }
    if (this.seenAuthNonces.size >= MAX_AUTH_NONCE_CACHE) {
      const cutoff = nowMs - 150_000;
      for (const [k, seenAt] of this.seenAuthNonces) {
        if (seenAt < cutoff) this.seenAuthNonces.delete(k);
      }
      if (this.seenAuthNonces.size >= MAX_AUTH_NONCE_CACHE) {
        const oldest = this.seenAuthNonces.keys().next().value;
        if (oldest) this.seenAuthNonces.delete(oldest);
      }
    }
    this.seenAuthNonces.set(replayKey, nowMs);

    return { deviceId, accountId: acc.accountId, role: acc.role };
  }

  private async handleHttp(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const access = this.checkInboundAccess(req);
    if (!access.allowed) {
      writeJson(res, 403, {
        error: 'inbound_scope_denied',
        scope: access.scope,
        message: access.reason ?? 'Inbound connection rejected by device Mesh address policy',
      });
      return;
    }

    const method = (req.method ?? 'GET').toUpperCase();
    const url = new URL(req.url ?? '/', 'https://localhost');
    const pathname = url.pathname;
    const search = url.search;
    const rawBody = method === 'POST' || method === 'PUT' || method === 'PATCH' ? await readRawBody(req) : Buffer.alloc(0);

    // 1. Public non-sensitive server info
    if (method === 'GET' && pathname === '/mesh/v1/info') {
      writeJson(res, 200, {
        ok: true,
        role: this.role,
        port: this.port,
        networkId: this.verifiedState?.networkId ?? null,
        networkName: this.verifiedState?.networkName ?? null,
        networkMode: this.verifiedState?.networkMode ?? null,
        controlTerm: this.verifiedState?.controlTerm ?? 0,
        latestSeq: this.verifiedState?.latestSeq ?? -1,
        caFingerprint: this.caFingerprint?.base32 ?? null,
        peerDeviceId: this.options.peerSecret?.deviceId ?? this.options.centerSecret.deviceId,
        allowedInboundScopes: {
          lan: this.connectionAddresses.allowLan,
          tailscale:
            this.connectionAddresses.allowTailscale &&
            Boolean(this.connectionAddresses.tailscaleAddress),
          public:
            this.connectionAddresses.allowPublic &&
            Boolean(this.connectionAddresses.publicAddress),
        },
      });
      return;
    }

    // 2. Control Log Read & Append (strictly authenticated to prevent unauthenticated ledger dumps & genesis hijacking)
    if (method === 'GET' && pathname === '/mesh/v1/control/log') {
      const auth = this.authenticateDeviceRequest(req, pathname, search, rawBody);
      if (!auth) {
        writeJson(res, 401, { error: 'unauthorized' });
        return;
      }
      const since = Number(url.searchParams.get('since') ?? '-1');
      const records = this.store.getControlLog(Number.isFinite(since) ? since : -1);
      writeJson(res, 200, {
        role: this.role,
        controlTerm: this.verifiedState?.controlTerm ?? 0,
        latestSeq: this.verifiedState?.latestSeq ?? -1,
        records,
      });
      return;
    }

    if (method === 'POST' && pathname === '/mesh/v1/control/append') {
      if (this.role !== 'primary') {
        writeJson(res, 403, {
          error: 'center_not_primary',
          role: this.role,
          message: 'Standby or recovery-readonly center cannot accept control writes',
        });
        return;
      }
      if (!this.verifiedState) {
        writeJson(res, 403, { error: 'center_uninitialized' });
        return;
      }
      const auth = this.authenticateDeviceRequest(req, pathname, search, rawBody);
      if (!auth) {
        writeJson(res, 401, { error: 'unauthorized' });
        return;
      }
      const body = parseJsonBuffer<{ record: SignedControlRecord }>(rawBody);
      if (!body.record) {
        writeJson(res, 400, { error: 'missing_record' });
        return;
      }
      const existing = this.store.getControlLog();
      const hw = this.store.getHighWaterMark(this.verifiedState.networkId);
      const nextState = verifyControlLog([...existing, body.record], hw ?? undefined);
      this.store.appendControlRecord(body.record);
      this.store.saveHighWaterMark(createHighWaterMark(nextState));
      this.verifiedState = nextState;
      this.ensureUpgradeServers(nextState);

      // Immediately disconnect newly revoked devices from relay & direct links
      for (const devId of nextState.revokedDeviceIds) {
        this.relayServer?.disconnectDevice(devId, 'revoked');
        this.options.onDeviceRevokedOrSuspended?.(devId, 'revoked');
      }
      // Sync team_accounts status if account removed
      for (const acc of nextState.accounts.values()) {
        if (!acc.active) {
          const row = this.store.getTeamAccountById(acc.accountId);
          if (row && row.status !== 'removed') {
            this.store.upsertTeamAccount({ ...row, status: 'removed', updatedAt: Date.now() });
            this.store.revokeTeamSessionsForAccount(acc.accountId);
          }
        }
      }

      this.options.onControlStateUpdated?.(nextState);
      writeJson(res, 200, {
        ok: true,
        seq: nextState.latestSeq,
        headHash: nextState.headHash,
        controlTerm: nextState.controlTerm,
      });
      return;
    }

    // 3. Primary-Only Freshness Lease (Standby STRICTLY forbidden from renewing 15m cross-account window!)
    if (method === 'GET' && pathname === '/mesh/v1/freshness') {
      if (this.role !== 'primary') {
        writeJson(res, 403, {
          error: 'standby_cannot_renew_freshness',
          role: this.role,
        });
        return;
      }
      const auth = this.authenticateDeviceRequest(req, pathname, search, rawBody);
      if (!auth || !this.verifiedState) {
        writeJson(res, 401, { error: 'unauthorized' });
        return;
      }
      const nonce = url.searchParams.get('nonce')?.trim() ?? '';
      if (!/^[0-9a-fA-F]{16,64}$/.test(nonce)) {
        writeJson(res, 400, { error: 'invalid_nonce' });
        return;
      }
      const lease = signPrimaryFreshnessLease({
        networkId: this.verifiedState.networkId,
        controlTerm: this.verifiedState.controlTerm,
        latestCommitSeq: this.verifiedState.latestSeq,
        latestHeadHash: this.verifiedState.headHash,
        clientNonce: nonce,
        serverTimeHint: Date.now(),
        centerPrivateKeyPkcs8: this.options.centerSecret.signSkPkcs8,
      });
      writeJson(res, 200, { lease });
      return;
    }

    // 4. Discovery Register & Grant-Filtered Resolve (minimal disclosure + SSRF validation)
    if (method === 'POST' && pathname === '/mesh/v1/discovery/register') {
      const auth = this.authenticateDeviceRequest(req, pathname, search, rawBody);
      if (!auth) {
        writeJson(res, 401, { error: 'unauthorized' });
        return;
      }
      const body = parseJsonBuffer<{ endpoints: PeerEndpointCandidate[] }>(rawBody);
      const rawEndpoints = Array.isArray(body.endpoints) ? body.endpoints.slice(0, 16) : [];
      const validated: PeerEndpointCandidate[] = [];
      for (const ep of rawEndpoints) {
        if (!ep || typeof ep !== 'object') continue;
        if (ep.kind !== 'lan' && ep.kind !== 'tailscale' && ep.kind !== 'public') continue;
        if (typeof ep.origin !== 'string') continue;
        if (!isValidMeshEndpointUrl(ep.origin, { requirePublicHost: ep.kind === 'public' })) {
          writeJson(res, 400, { error: 'invalid_endpoint_candidate', origin: ep.origin });
          return;
        }
        validated.push({ kind: ep.kind, origin: ep.origin });
      }
      this.store.upsertPeerEndpoints(auth.deviceId, validated);
      writeJson(res, 200, { ok: true });
      return;
    }

    if (method === 'POST' && pathname === '/mesh/v1/discovery/resolve') {
      const auth = this.authenticateDeviceRequest(req, pathname, search, rawBody);
      if (!auth || !this.verifiedState) {
        writeJson(res, 401, { error: 'unauthorized' });
        return;
      }
      const body = parseJsonBuffer<{ targetDeviceId: string }>(rawBody);
      const targetDev = this.verifiedState.devices.get(body.targetDeviceId);
      if (!targetDev || !targetDev.active) {
        writeJson(res, 404, { error: 'not_found' });
        return;
      }
      const sameAccount = targetDev.accountId === auth.accountId;
      if (sameAccount) {
        writeJson(res, 200, {
          deviceId: targetDev.deviceId,
          deviceName: targetDev.deviceName,
          onlineOnRelay: this.relayServer?.connectedDeviceIds.includes(targetDev.deviceId) ?? false,
          transportPolicy: 'direct-or-relay',
          endpoints: this.store.getPeerEndpoints(targetDev.deviceId),
        });
        return;
      }

      // Cross-account: disclose ONLY if an active grant exists, and hide IPs when `relay-only`!
      const grants = listAuthorizedGrantsForAccount({
        state: this.verifiedState,
        hostDeviceId: targetDev.deviceId,
        granteeAccountId: auth.accountId,
        nowWallMs: this.now(),
      });
      if (grants.length === 0) {
        writeJson(res, 403, { error: 'no_grant_for_discovery' });
        return;
      }
      const allRelayOnly = grants.every((g) => g.transportPolicy === 'relay-only');
      writeJson(res, 200, {
        deviceId: targetDev.deviceId,
        onlineOnRelay: this.relayServer?.connectedDeviceIds.includes(targetDev.deviceId) ?? false,
        transportPolicy: allRelayOnly ? 'relay-only' : 'direct-or-relay',
        // Hide direct IP endpoints when owner set relay-only!
        endpoints: allRelayOnly ? [] : this.store.getPeerEndpoints(targetDev.deviceId),
      });
      return;
    }

    // 5. Blind 128-bit Pairing Rendezvous (Center NEVER sees pairSecret or plaintext bundles)
    if (method === 'POST' && pathname === '/mesh/v1/pair/request') {
      const body = parseJsonBuffer<{ lookupId: string; requestBox: AeadBox; ttlMs?: number }>(rawBody);
      if (!body.lookupId || !body.requestBox) {
        writeJson(res, 400, { error: 'invalid_pair_request' });
        return;
      }
      this.pairSlots.set(body.lookupId, {
        lookupId: body.lookupId,
        requestBox: body.requestBox,
        expiresAt: Date.now() + Math.min(body.ttlMs ?? 300_000, 600_000),
      });
      writeJson(res, 200, { ok: true });
      return;
    }

    if (method === 'GET' && pathname.startsWith('/mesh/v1/pair/request/')) {
      const lookupId = decodeURIComponent(pathname.slice('/mesh/v1/pair/request/'.length));
      const slot = this.pairSlots.get(lookupId);
      if (!slot || Date.now() >= slot.expiresAt || !slot.requestBox) {
        writeJson(res, 404, { error: 'pair_request_not_found' });
        return;
      }
      writeJson(res, 200, { requestBox: slot.requestBox });
      return;
    }

    if (method === 'POST' && pathname === '/mesh/v1/pair/approve') {
      const auth = this.authenticateDeviceRequest(req, pathname, search, rawBody);
      if (!auth) {
        writeJson(res, 401, { error: 'unauthorized' });
        return;
      }
      const body = parseJsonBuffer<{ lookupId: string; approvalBox: AeadBox }>(rawBody);
      const slot = this.pairSlots.get(body.lookupId);
      if (!slot || Date.now() >= slot.expiresAt) {
        writeJson(res, 404, { error: 'pair_slot_not_found' });
        return;
      }
      slot.approvalBox = body.approvalBox;
      writeJson(res, 200, { ok: true });
      return;
    }

    if (method === 'GET' && pathname.startsWith('/mesh/v1/pair/approval/')) {
      const lookupId = decodeURIComponent(pathname.slice('/mesh/v1/pair/approval/'.length));
      const slot = this.pairSlots.get(lookupId);
      if (!slot || Date.now() >= slot.expiresAt || !slot.approvalBox) {
        writeJson(res, 404, { error: 'pair_approval_pending' });
        return;
      }
      const approvalBox = slot.approvalBox;
      this.pairSlots.delete(lookupId); // One-time consumption
      writeJson(res, 200, { approvalBox });
      return;
    }

    // 6. Strict 2-Round LAN SPAKE2 Short-Code Pairing Exchange (hard 3-attempt lockout, zero offline brute force)
    if (method === 'POST' && pathname === '/mesh/v1/pair/lan/exchange') {
      const body = parseJsonBuffer<{
        pairSessionId: string;
        phase?: 'init' | 'confirm';
        peerId: string;
        peerSpakeMsg?: string;
        peerConfirm?: string;
        deviceName?: string;
        deviceClass?: 'personal' | 'headless-host';
        bundle?: DevicePublicKeyBundle;
        proof?: { signProof: string; transportProof: string };
      }>(rawBody);
      const sess = this.lanShortCodeSessions.get(body.pairSessionId);
      if (!sess || Date.now() >= sess.expiresAt || sess.guard.isLocked) {
        writeJson(res, 403, { error: 'lan_pair_session_invalid_or_locked' });
        return;
      }
      const networkId = this.verifiedState?.networkId ?? 'personal-init';
      const context = `${networkId}|${this.leafCertSha256Hex}|${sess.pairSessionId}`;
      const idA = this.options.peerSecret?.deviceId ?? this.options.centerSecret.deviceId;
      const phase = body.phase ?? (body.peerConfirm ? 'confirm' : 'init');

      if (phase === 'init') {
        if (
          typeof body.peerId !== 'string' ||
          typeof body.peerSpakeMsg !== 'string' ||
          !body.bundle ||
          !body.proof ||
          typeof body.deviceName !== 'string'
        ) {
          writeJson(res, 400, { error: 'malformed_lan_pair_init' });
          return;
        }
        // Verify peerId matches public bundle and possession proof BEFORE allocating challenge
        if (computeDeviceId(body.bundle) !== body.peerId) {
          writeJson(res, 400, { error: 'peer_id_bundle_mismatch' });
          return;
        }
        if (
          !verifyDevicePossessionProof({
            networkId,
            accountId: 'pending-lan-pair',
            publicBundle: body.bundle,
            proof: body.proof,
          })
        ) {
          writeJson(res, 400, { error: 'invalid_device_possession_proof' });
          return;
        }
        if (sess.challenges.size >= 8) {
          writeJson(res, 429, { error: 'too_many_lan_pair_challenges' });
          return;
        }
        const spakeA = createSpake2Peer({
          role: 'A',
          password: sess.shortCode,
          context,
          idA,
          idB: body.peerId,
        });
        try {
          const resA = spakeA.finish(body.peerSpakeMsg);
          sess.challenges.set(body.peerId, {
            peerId: body.peerId,
            deviceName: body.deviceName,
            deviceClass: body.deviceClass === 'headless-host' ? 'headless-host' : 'personal',
            bundle: body.bundle,
            proof: body.proof,
            sharedKey: resA.sharedKey,
            initiatorConfirm: resA.outboundConfirm,
            verifyPeerConfirm: resA.verifyPeerConfirm,
            expiresAt: Date.now() + 60_000,
          });
          // Round 1 NEVER reveals initiatorConfirm so an attacker cannot mount an offline dictionary attack!
          writeJson(res, 200, {
            ok: true,
            phase: 'challenge',
            initiatorId: idA,
            initiatorSpakeMsg: spakeA.outboundMessage,
            ...(sess.accountId ? { accountId: sess.accountId } : {}),
            tlsCertSha256Hex: this.leafCertSha256Hex,
          });
        } catch {
          const lock = sess.guard.recordFailure();
          writeJson(res, 403, {
            error: lock.locked ? 'lan_pair_locked' : 'spake2_failed',
            remainingAttempts: lock.remaining,
          });
        }
        return;
      }

      // Round 2 (`confirm`): MUST present a valid `peerConfirm`; wrong confirmation increments the 3-attempt lockout!
      const challenge = sess.challenges.get(body.peerId);
      if (!challenge || Date.now() >= challenge.expiresAt) {
        writeJson(res, 403, { error: 'lan_pair_challenge_missing_or_expired' });
        return;
      }
      sess.challenges.delete(body.peerId);
      if (typeof body.peerConfirm !== 'string' || !challenge.verifyPeerConfirm(body.peerConfirm)) {
        const lock = sess.guard.recordFailure();
        writeJson(res, 403, {
          error: lock.locked ? 'lan_pair_locked' : 'invalid_short_code',
          remainingAttempts: lock.remaining,
        });
        return;
      }

      const rawBindProof = (body as { bindProof?: { signProof: string; transportProof: string } }).bindProof;
      let storedProof = challenge.proof;
      if (rawBindProof && sess.accountId) {
        if (
          !verifyDevicePossessionProof({
            networkId: this.verifiedState?.networkId ?? 'pending',
            accountId: sess.accountId,
            publicBundle: challenge.bundle,
            proof: rawBindProof,
          })
        ) {
          writeJson(res, 400, { error: 'invalid_device_bind_proof' });
          return;
        }
        storedProof = rawBindProof;
      }

      sess.pendingPeer = {
        peerId: challenge.peerId,
        deviceName: challenge.deviceName,
        deviceClass: challenge.deviceClass,
        bundle: challenge.bundle,
        proof: storedProof,
        sharedKey: challenge.sharedKey,
        approved: false,
      };
      writeJson(res, 200, {
        ok: true,
        phase: 'confirmed',
        initiatorId: idA,
        initiatorConfirm: challenge.initiatorConfirm,
        tlsCertSha256Hex: this.leafCertSha256Hex,
      });
      return;
    }

    if (method === 'GET' && pathname.startsWith('/mesh/v1/pair/lan/status/')) {
      const pairSessionId = decodeURIComponent(pathname.slice('/mesh/v1/pair/lan/status/'.length));
      const sess = this.lanShortCodeSessions.get(pairSessionId);
      if (!sess?.pendingPeer) {
        writeJson(res, 404, { error: 'not_found' });
        return;
      }
      const presentedToken = String(req.headers['x-mesh-lan-token'] ?? '');
      const expectedToken = computeLanStatusToken(sess.pendingPeer.sharedKey, pairSessionId);
      if (!timingSafeHexEqual(presentedToken, expectedToken)) {
        writeJson(res, 401, { error: 'unauthorized_lan_status' });
        return;
      }
      if (!sess.pendingPeer.approved) {
        writeJson(res, 202, { status: 'awaiting_owner_approval' });
        return;
      }
      const payload = sess.pendingPeer.approvalPayload ?? {};
      const aad = Buffer.from(`lodynest-mesh/lan-approval/v1\0${pairSessionId}`, 'utf8');
      const approvalBox = sealAead(
        sess.pendingPeer.sharedKey,
        Buffer.from(JSON.stringify(payload), 'utf8'),
        aad,
        'aes-256-gcm'
      );
      this.lanShortCodeSessions.delete(pairSessionId);
      writeJson(res, 200, { status: 'approved', approvalBox });
      return;
    }

    // 7. Team Mode Center Auth, Invites, Directory, Approvals, Audit & Failover
    if (pathname.startsWith('/mesh/v1/team/')) {
      await this.handleTeamRoute(req, res, method, pathname, search, rawBody);
      return;
    }

    // 8. Resource-level Encrypted Replica Store (`K_session` Opaque Ciphertexts)
    if (pathname.startsWith('/mesh/v1/replica/')) {
      await this.handleReplicaRoute(req, res, method, pathname, search, rawBody);
      return;
    }

    // 9. LodyNest Web (STRICTLY opt-in: default-closed -> 404 unless webAuth.isWebEnabled() === true)
    if (this.options.webAuth?.isWebEnabled()) {
      const handled = await this.handleWebRoute(req, res, method, pathname, rawBody);
      if (handled) return;
    }

    writeJson(res, 404, { error: 'not_found' });
  }

  private writeWebError(res: http.ServerResponse, err: unknown): void {
    if (err instanceof MeshWebAuthError) {
      const headers: Record<string, string | number> = {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      };
      if (err.retryAfterSeconds !== undefined) {
        headers['Retry-After'] = String(err.retryAfterSeconds);
      }
      const body = JSON.stringify({ error: err.code, message: err.message });
      headers['Content-Length'] = Buffer.byteLength(body);
      res.writeHead(err.status, headers);
      res.end(body);
      return;
    }
    writeJson(res, 500, {
      error: 'web_internal_error',
      message: err instanceof Error ? err.message : String(err),
    });
  }

  private writeWebJson(
    res: http.ServerResponse,
    status: number,
    payload: unknown,
    extraHeaders?: Record<string, string>
  ): void {
    const text = JSON.stringify(payload);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(text),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...extraHeaders,
    });
    res.end(text);
  }

  private async handleWebRoute(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    method: string,
    pathname: string,
    rawBody: Buffer
  ): Promise<boolean> {
    const webAuth = this.options.webAuth;
    if (!webAuth || !webAuth.isWebEnabled()) return false;

    const rawHost = Array.isArray(req.headers.host) ? req.headers.host[0] : req.headers.host;
    const remoteIp =
      (this.options.resolveRemoteAddress ? this.options.resolveRemoteAddress(req) : req.socket.remoteAddress) ??
      '';
    const userAgent = String(req.headers['user-agent'] ?? '');

    // 9a. Login Gate static assets (tiny CSS/JS, zero business code)
    if (method === 'GET' && pathname === '/web/v1/assets/login.css') {
      const css = renderMeshWebLoginCss();
      res.writeHead(200, {
        'Content-Type': 'text/css; charset=utf-8',
        'Content-Length': Buffer.byteLength(css),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(css);
      return true;
    }
    if (method === 'GET' && pathname === '/web/v1/assets/login.js') {
      const js = renderMeshWebLoginJs();
      res.writeHead(200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Content-Length': Buffer.byteLength(js),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(js);
      return true;
    }

    // 9b. Controlled Private Root CA Trust Bootstrap (only active when Web is enabled)
    if (method === 'GET' && (pathname === '/bootstrap' || pathname === '/bootstrap/')) {
      if (!this.caFingerprint) {
        writeJson(res, 503, { error: 'pki_unavailable' });
        return true;
      }
      const html = renderMeshWebBootstrapHtml({
        origin: `https://${rawHost || `127.0.0.1:${this.port}`}`,
        caFingerprint: this.caFingerprint,
        passkeyRpId: webAuth.getConfig().passkeyRpId,
      });
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': Buffer.byteLength(html),
        'Cache-Control': 'no-store',
        'Content-Security-Policy': buildMeshWebCspHeader(),
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
      });
      res.end(html);
      return true;
    }
    if (method === 'GET' && pathname === '/bootstrap/ca.crt') {
      res.writeHead(200, {
        'Content-Type': 'application/x-x509-ca-cert',
        'Content-Disposition': 'attachment; filename="lodynest-mesh-ca.crt"',
        'Content-Length': Buffer.byteLength(this.caCertPem),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(this.caCertPem);
      return true;
    }
    if (method === 'GET' && pathname === '/bootstrap/lodynest.mobileconfig') {
      const xml = generateAppleMobileConfig({
        caCertPem: this.caCertPem,
        serverLabel: webAuth.getConfig().passkeyRpId ?? rawHost ?? 'LodyNest Mesh',
      });
      res.writeHead(200, {
        'Content-Type': 'application/x-apple-aspen-config; charset=utf-8',
        'Content-Disposition': 'attachment; filename="lodynest-mesh-ca.mobileconfig"',
        'Content-Length': Buffer.byteLength(xml),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(xml);
      return true;
    }

    // 9c. Web Auth & Passkey APIs
    if (pathname.startsWith('/web/v1/')) {
      try {
        if (method === 'GET' && pathname === '/web/v1/auth/status') {
          const session = webAuth.authenticateCookie(req.headers.cookie);
          this.writeWebJson(res, 200, {
            ...webAuth.getPublicStatus(rawHost ?? null),
            authenticated: Boolean(session),
          });
          return true;
        }

        // Enforce strict same-origin + custom header CSRF protection on all state-changing Web endpoints
        if (method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE') {
          const csrf = validateSameOriginRequest(req, { requireCsrfHeader: true });
          if (!csrf.ok) {
            writeJson(res, 403, { error: csrf.reason, message: 'Cross-origin or missing CSRF header rejected.' });
            return true;
          }
        }

        if (method === 'POST' && pathname === '/web/v1/auth/login/password') {
          const body = parseJsonBuffer<{ password?: string }>(rawBody);
          const issued = webAuth.authenticateWithPassword({
            password: typeof body.password === 'string' ? body.password : '',
            remoteIp,
            userAgent,
          });
          this.writeWebJson(
            res,
            200,
            { ok: true, sessionId: issued.session.sessionId, authMethod: 'password' },
            { 'Set-Cookie': issued.setCookieHeader }
          );
          return true;
        }

        if (method === 'POST' && pathname === '/web/v1/auth/passkey/login/options') {
          const opts = webAuth.beginPasskeyLogin({ requestHost: rawHost ?? null, remoteIp });
          this.writeWebJson(res, 200, opts);
          return true;
        }

        if (method === 'POST' && pathname === '/web/v1/auth/passkey/login/verify') {
          const body = parseJsonBuffer<{
            challenge?: string;
            credentialId?: string;
            clientDataJSON?: string;
            authenticatorData?: string;
            signature?: string;
          }>(rawBody);
          if (
            typeof body.challenge !== 'string' ||
            typeof body.credentialId !== 'string' ||
            typeof body.clientDataJSON !== 'string' ||
            typeof body.authenticatorData !== 'string' ||
            typeof body.signature !== 'string'
          ) {
            throw new MeshWebAuthError('malformed_passkey_assertion', 'Missing Passkey assertion fields.', 400);
          }
          const issued = webAuth.finishPasskeyLogin({
            challenge: body.challenge,
            credentialId: body.credentialId,
            clientDataJSON: body.clientDataJSON,
            authenticatorData: body.authenticatorData,
            signature: body.signature,
            remoteIp,
            userAgent,
          });
          this.writeWebJson(
            res,
            200,
            {
              ok: true,
              sessionId: issued.session.sessionId,
              authMethod: 'passkey',
              passkeyOnlyActivated: issued.passkeyOnlyActivated,
            },
            { 'Set-Cookie': issued.setCookieHeader }
          );
          return true;
        }

        if (method === 'POST' && pathname === '/web/v1/auth/passkey/enroll/options') {
          const session = webAuth.authenticateCookie(req.headers.cookie);
          const body = parseJsonBuffer<{ enrollToken?: string; label?: string }>(rawBody);
          const opts = webAuth.beginPasskeyEnrollment({
            requestHost: rawHost ?? null,
            session,
            enrollToken: typeof body.enrollToken === 'string' ? body.enrollToken : null,
            label: typeof body.label === 'string' ? body.label : null,
            remoteIp,
          });
          this.writeWebJson(res, 200, opts);
          return true;
        }

        if (method === 'POST' && pathname === '/web/v1/auth/passkey/enroll/verify') {
          const body = parseJsonBuffer<{
            challenge?: string;
            clientDataJSON?: string;
            attestationObject?: string;
            transports?: string[];
            label?: string;
          }>(rawBody);
          if (
            typeof body.challenge !== 'string' ||
            typeof body.clientDataJSON !== 'string' ||
            typeof body.attestationObject !== 'string'
          ) {
            throw new MeshWebAuthError('malformed_passkey_attestation', 'Missing Passkey registration fields.', 400);
          }
          const result = webAuth.finishPasskeyEnrollment({
            challenge: body.challenge,
            clientDataJSON: body.clientDataJSON,
            attestationObject: body.attestationObject,
            transports: body.transports,
            label: body.label,
            remoteIp,
            userAgent,
          });
          this.writeWebJson(
            res,
            200,
            {
              ok: true,
              passkey: result.passkey,
              requiresAssertionVerification: result.requiresAssertionVerification,
              verifyAssertionOptions: result.verifyAssertionOptions,
            },
            result.session ? { 'Set-Cookie': result.session.setCookieHeader } : undefined
          );
          return true;
        }

        // Everything below under `/web/v1/*` requires an authenticated Web session cookie!
        const session = webAuth.authenticateCookie(req.headers.cookie);
        if (!session) {
          writeJson(res, 401, { error: 'unauthorized' });
          return true;
        }

        if (method === 'POST' && pathname === '/web/v1/auth/logout') {
          webAuth.revokeSession(session.sessionId);
          this.writeWebJson(res, 200, { ok: true }, { 'Set-Cookie': buildSessionClearCookieHeader() });
          return true;
        }

        if (method === 'GET' && pathname === '/web/v1/auth/sessions') {
          const snap = webAuth.getAdminSnapshot();
          this.writeWebJson(res, 200, {
            authMode: snap.authMode,
            hasPassword: snap.hasPassword,
            passkeyRpId: snap.passkeyRpId,
            passkeys: snap.passkeys,
            sessions: snap.activeSessions.map((s) => ({
              ...s,
              current: s.sessionId === session.sessionId,
            })),
          });
          return true;
        }

        if (method === 'POST' && pathname === '/web/v1/auth/sessions/revoke-all') {
          const count = webAuth.revokeAllSessions();
          this.writeWebJson(
            res,
            200,
            { ok: true, revokedCount: count },
            { 'Set-Cookie': buildSessionClearCookieHeader() }
          );
          return true;
        }

        if (method === 'DELETE' && pathname.startsWith('/web/v1/auth/sessions/')) {
          const targetId = decodeURIComponent(pathname.slice('/web/v1/auth/sessions/'.length));
          const revoked = webAuth.revokeSession(targetId);
          const extra =
            targetId === session.sessionId ? { 'Set-Cookie': buildSessionClearCookieHeader() } : undefined;
          this.writeWebJson(res, revoked ? 200 : 404, { ok: revoked }, extra);
          return true;
        }

        if (method === 'GET' && pathname === '/web/v1/passkeys') {
          this.writeWebJson(res, 200, { passkeys: webAuth.getAdminSnapshot().passkeys });
          return true;
        }

        if (method === 'DELETE' && pathname.startsWith('/web/v1/passkeys/')) {
          const credId = decodeURIComponent(pathname.slice('/web/v1/passkeys/'.length));
          webAuth.revokePasskey(credId);
          this.writeWebJson(res, 200, { ok: true });
          return true;
        }

        if (method === 'PATCH' && pathname === '/web/v1/auth/settings') {
          const body = parseJsonBuffer<{
            newPassword?: string;
            authMode?: 'password' | 'password-and-passkey' | 'passkey-only';
            passkeyRpId?: string | null;
          }>(rawBody);
          if (body.passkeyRpId !== undefined) {
            webAuth.setPasskeyRpConfig({ rpId: body.passkeyRpId });
            this.reloadTlsContext();
          }
          if (body.authMode !== undefined) {
            webAuth.setAuthMode(body.authMode, { newPassword: body.newPassword });
          } else if (body.newPassword !== undefined) {
            webAuth.setPassword(body.newPassword);
          }
          this.writeWebJson(res, 200, { ok: true, status: webAuth.getPublicStatus(rawHost ?? null) });
          return true;
        }

        if (method === 'GET' && pathname.startsWith('/web/v1/resource/')) {
          if (!this.webBridge) {
            writeJson(res, 503, { error: 'web_bridge_unavailable' });
            return true;
          }
          await this.webBridge.handleResourceRequest(req, res, session);
          return true;
        }

        writeJson(res, 404, { error: 'web_route_not_found' });
        return true;
      } catch (err) {
        this.writeWebError(res, err);
        return true;
      }
    }

    // 9d. Two-Stage Static SPA Gating: unauthenticated browsers NEVER receive the main app bundle!
    if (method !== 'GET' && method !== 'HEAD') {
      return false;
    }

    const session = webAuth.authenticateCookie(req.headers.cookie);
    const hasFileExt = /\.[a-z0-9]{1,8}$/i.test(pathname);
    const isPublicIcon =
      pathname === '/favicon.ico' ||
      pathname === '/favicon.svg' ||
      pathname === '/apple-touch-icon.png';

    if (!session) {
      if (hasFileExt && !isPublicIcon && !pathname.endsWith('.html')) {
        writeJson(res, 401, { error: 'unauthorized' });
        return true;
      }
      if (!isPublicIcon) {
        const html = renderMeshWebLoginHtml();
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Length': Buffer.byteLength(html),
          'Cache-Control': 'no-store',
          'Content-Security-Policy': buildMeshWebCspHeader(),
          'Referrer-Policy': 'no-referrer',
          'X-Content-Type-Options': 'nosniff',
          'X-Frame-Options': 'DENY',
        });
        res.end(method === 'HEAD' ? undefined : html);
        return true;
      }
    }

    // Authenticated browser (or public favicon): serve from `webDistDir` with symlink/traversal guard + SPA fallback
    if (this.options.webDistDir) {
      try {
        const realRoot = fs.realpathSync(this.options.webDistDir);
        const safeRel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
        const candidate = path.resolve(realRoot, safeRel);
        let targetFile: string | null = null;
        if (fs.existsSync(candidate)) {
          const realCandidate = fs.realpathSync(candidate);
          const rel = path.relative(realRoot, realCandidate);
          if (
            rel &&
            !rel.startsWith('..') &&
            !path.isAbsolute(rel) &&
            fs.statSync(realCandidate).isFile()
          ) {
            targetFile = realCandidate;
          }
        }
        // SPA client-side route fallback to index.html (never for missing asset files)
        if (!targetFile && session && !hasFileExt) {
          const indexCandidate = path.resolve(realRoot, 'index.html');
          if (fs.existsSync(indexCandidate)) {
            targetFile = fs.realpathSync(indexCandidate);
          }
        }
        if (targetFile) {
          const data = fs.readFileSync(targetFile);
          const ext = path.extname(targetFile).toLowerCase();
          const contentType = STATIC_MIME_TYPES[ext] ?? 'application/octet-stream';
          const isHtml = ext === '.html';
          const isImmutableAsset = safeRel.startsWith('assets/');
          res.writeHead(200, {
            'Content-Type': contentType,
            'Content-Length': data.length,
            'Cache-Control': isImmutableAsset ? 'private, max-age=31536000, immutable' : 'no-store',
            'X-Content-Type-Options': 'nosniff',
            ...(isHtml
              ? {
                  'Content-Security-Policy': buildMeshWebCspHeader(),
                  'Referrer-Policy': 'no-referrer',
                  'X-Frame-Options': 'DENY',
                }
              : {}),
          });
          res.end(method === 'HEAD' ? undefined : data);
          return true;
        }
      } catch {
        // Invalid path or broken symlink -> fall through
      }
    }

    if (isPublicIcon) {
      const svg =
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#111827"/><text x="32" y="42" text-anchor="middle" font-family="system-ui,-apple-system,sans-serif" font-size="28" font-weight="700" fill="#ffffff">LN</text></svg>';
      res.writeHead(200, {
        'Content-Type': 'image/svg+xml; charset=utf-8',
        'Content-Length': Buffer.byteLength(svg),
        'Cache-Control': 'public, max-age=86400',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(method === 'HEAD' ? undefined : svg);
      return true;
    }

    if (session && !hasFileExt) {
      const fallback = `<!doctype html><html><body style="font-family:system-ui;padding:32px"><h1>LodyNest Web</h1><p>Authenticated, but the Web UI bundle (<code>web-mesh-dist/</code>) is not installed on this node.</p></body></html>`;
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': Buffer.byteLength(fallback),
        'Cache-Control': 'no-store',
        'Content-Security-Policy': buildMeshWebCspHeader(),
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(method === 'HEAD' ? undefined : fallback);
      return true;
    }

    return false;
  }

  private checkLoginRateLimit(key: string): boolean {
    const nowMs = this.now();
    const rec = this.loginFailures.get(key);
    if (!rec || nowMs >= rec.resetAt) return true;
    return rec.count < LOGIN_RATE_LIMIT_MAX_FAILURES;
  }

  private recordLoginFailure(key: string): void {
    const nowMs = this.now();
    const rec = this.loginFailures.get(key);
    if (!rec || nowMs >= rec.resetAt) {
      this.loginFailures.set(key, { count: 1, resetAt: nowMs + LOGIN_RATE_LIMIT_WINDOW_MS });
      return;
    }
    rec.count += 1;
  }

  private async handleTeamRoute(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    method: string,
    pathname: string,
    search: string,
    rawBody: Buffer
  ): Promise<void> {
    const state = this.verifiedState;
    if (!state || state.networkMode !== 'team') {
      writeJson(res, 400, { error: 'not_in_team_mode' });
      return;
    }

    // Team Member Directory (Minimal Disclosure: accountId, membershipId, displayName, role, active device public keys only!)
    if (method === 'GET' && pathname === '/mesh/v1/team/directory') {
      const auth = this.authenticateDeviceRequest(req, pathname, search, rawBody);
      if (!auth) {
        writeJson(res, 401, { error: 'unauthorized' });
        return;
      }
      const members = [...state.accounts.values()].map((acc) => {
        const teamRow = this.store.getTeamAccountById(acc.accountId);
        const activeDevicePublicKeys = [...state.devices.values()]
          .filter(
            (d) =>
              d.active &&
              d.accountId === acc.accountId &&
              d.membershipId === acc.membershipId &&
              d.deviceClass !== 'center'
          )
          .map((d) => ({
            deviceId: d.deviceId,
            deviceClass: d.deviceClass,
            bundle: d.bundle,
          }));
        return {
          accountId: acc.accountId,
          membershipId: acc.membershipId,
          displayName: acc.displayName,
          role: acc.role,
          status: !acc.active ? 'removed' : (teamRow?.status ?? 'active'),
          // Never expose device hostnames, IPs, or private workspace/session titles in directory!
          activeDevicePublicKeys,
        };
      });
      writeJson(res, 200, { networkId: state.networkId, members });
      return;
    }

    // Create Team Invite (Owner / Admin personal device registers its cryptographically verified SignedInviteOffer)
    if (method === 'POST' && pathname === '/mesh/v1/team/invites') {
      if (this.role !== 'primary') {
        writeJson(res, 403, { error: 'center_not_primary' });
        return;
      }
      const auth = this.authenticateDeviceRequest(req, pathname, search, rawBody);
      if (!auth || (auth.role !== 'owner' && auth.role !== 'admin')) {
        writeJson(res, 403, { error: 'requires_admin' });
        return;
      }
      const body = parseJsonBuffer<{
        offer: SignedInviteOffer;
        inviteSecret: string;
        note?: string;
      }>(rawBody);
      if (
        !body.offer ||
        typeof body.inviteSecret !== 'string' ||
        body.inviteSecret.length < 16 ||
        body.offer.networkId !== state.networkId ||
        body.offer.issuerDeviceId !== auth.deviceId ||
        !Number.isInteger(body.offer.maxUses) ||
        body.offer.maxUses < 1
      ) {
        writeJson(res, 400, { error: 'invalid_invite_payload' });
        return;
      }
      if (body.offer.role === 'admin' && auth.role !== 'owner') {
        writeJson(res, 403, { error: 'requires_owner_for_admin_invite' });
        return;
      }
      const issuerDev = state.devices.get(auth.deviceId);
      if (!issuerDev || !verifySignedInviteOffer(body.offer, issuerDev.bundle.signPk)) {
        writeJson(res, 400, { error: 'invalid_invite_offer_signature' });
        return;
      }
      try {
        this.store.saveTeamInvite({
          inviteId: body.offer.inviteId,
          inviteSecretHash: sha256Hex(body.inviteSecret),
          offer: body.offer,
          maxUses: body.offer.maxUses,
          usedCount: 0,
          expiresAt: body.offer.expiresAt,
          revoked: false,
          note: body.note,
          createdByAccountId: auth.accountId,
          createdAt: Date.now(),
        });
      } catch {
        writeJson(res, 409, { error: 'invite_id_already_exists' });
        return;
      }
      this.store.appendAudit({
        actorAccountId: auth.accountId,
        actorDeviceId: auth.deviceId,
        action: 'invite_created',
        targetId: body.offer.inviteId,
        metaJson: JSON.stringify({
          role: body.offer.role,
          approvalMode: body.offer.approvalMode,
          maxUses: body.offer.maxUses,
        }),
        createdAt: Date.now(),
      });
      writeJson(res, 200, { ok: true, inviteId: body.offer.inviteId });
      return;
    }

    // Redeem Team Invite (new member registers account + first device)
    if (method === 'POST' && pathname === '/mesh/v1/team/join') {
      if (this.role !== 'primary') {
        writeJson(res, 403, { error: 'center_not_primary' });
        return;
      }
      const body = parseJsonBuffer<{
        inviteId: string;
        inviteSecret: string;
        accountId?: string;
        email: string;
        displayName: string;
        password: string;
        deviceName: string;
        deviceClass?: 'personal' | 'headless-host';
        bundle: DevicePublicKeyBundle;
        proof: { signProof: string; transportProof: string };
      }>(rawBody);
      const invite = this.store.getTeamInvite(body.inviteId);
      if (
        !invite ||
        invite.revoked ||
        invite.usedCount >= invite.maxUses ||
        this.now() > invite.expiresAt ||
        typeof body.inviteSecret !== 'string' ||
        !timingSafeHexEqual(invite.inviteSecretHash, sha256Hex(body.inviteSecret))
      ) {
        writeJson(res, 403, { error: 'invalid_or_expired_invite' });
        return;
      }
      const cleanEmail = body.email.trim().toLowerCase();
      if (invite.offer.targetEmail && invite.offer.targetEmail !== cleanEmail) {
        writeJson(res, 403, { error: 'invite_email_mismatch' });
        return;
      }

      const existingAcc = this.store.getTeamAccountByEmail(cleanEmail);
      if (existingAcc && existingAcc.status === 'active') {
        writeJson(res, 409, { error: 'email_already_registered' });
        return;
      }

      // On rejoin, keep existing accountId (if client used a new one, inform it to re-sign possess)
      // and ALWAYS allocate a fresh membershipId so prior grants never revive!
      const proposedId =
        typeof body.accountId === 'string' && /^acc_[0-9a-f]{16}$/.test(body.accountId)
          ? body.accountId
          : `acc_${crypto.randomBytes(8).toString('hex')}`;
      if (existingAcc && body.accountId !== existingAcc.accountId) {
        writeJson(res, 409, {
          error: 'rejoin_account_id_required',
          accountId: existingAcc.accountId,
        });
        return;
      }
      const accountId = existingAcc?.accountId ?? proposedId;
      const membershipId = `mem_${crypto.randomBytes(10).toString('hex')}`;
      if (
        !verifyDevicePossessionProof({
          networkId: state.networkId,
          accountId,
          publicBundle: body.bundle,
          proof: body.proof,
        })
      ) {
        writeJson(res, 400, { error: 'invalid_device_possession_proof' });
        return;
      }

      const passwordHash = hashAccountPassword(body.password);
      const deviceClass = body.deviceClass ?? 'personal';

      if (invite.offer.approvalMode === 'explicit') {
        const approvalId = `apr_${crypto.randomBytes(8).toString('hex')}`;
        const verificationCode = String(crypto.randomInt(100_000, 999_999));
        this.store.savePendingApproval({
          approvalId,
          kind: 'account_join',
          accountId,
          verificationCode,
          payload: {
            inviteId: invite.inviteId,
            email: cleanEmail,
            displayName: body.displayName,
            passwordHash,
            role: invite.offer.role,
            membershipId,
            deviceName: body.deviceName,
            deviceClass,
            bundle: body.bundle,
            proof: body.proof,
          },
          status: 'pending',
          createdAt: Date.now(),
          expiresAt: Date.now() + 24 * 60 * 60 * 1000,
        });
        writeJson(res, 202, {
          status: 'pending_approval',
          approvalId,
          verificationCode,
          accountId,
          membershipId,
        });
        return;
      }

      // Atomically consume an invite use slot to prevent TOCTOU over-redemption.
      if (!this.store.consumeTeamInviteUsage(invite.inviteId, this.now())) {
        writeJson(res, 403, { error: 'invite_exhausted_or_expired' });
        return;
      }

      // `signed-offer` mode: Center submits Admin-pre-signed SignedInviteOffer directly into Control Log!
      const record = signControlRecordAsCenter({
        seq: state.latestSeq + 1,
        prevHash: state.headHash,
        controlTerm: state.controlTerm,
        op: {
          opTag: MeshOpTag.AdmitAccount,
          payload: {
            accountId,
            membershipId,
            displayName: body.displayName,
            email: cleanEmail,
            role: invite.offer.role,
            initialDevice: {
              deviceName: body.deviceName,
              deviceClass,
              bundle: body.bundle,
              proof: body.proof,
            },
            inviteOffer: invite.offer,
            admittedAt: Math.max(this.now(), state.latestTimestamp),
          },
        },
        centerDeviceId: this.options.centerSecret.deviceId,
        centerPrivateKeyPkcs8: this.options.centerSecret.signSkPkcs8,
      });

      const existingLog = this.store.getControlLog();
      const hw = this.store.getHighWaterMark(state.networkId);
      const nextState = verifyControlLog([...existingLog, record], hw ?? undefined);
      this.store.appendControlRecord(record);
      this.store.saveHighWaterMark(createHighWaterMark(nextState));
      this.verifiedState = nextState;

      const now = Date.now();
      this.store.upsertTeamAccount({
        accountId,
        email: cleanEmail,
        displayName: body.displayName,
        passwordHash,
        role: invite.offer.role,
        membershipId,
        status: 'active',
        createdAt: existingAcc?.createdAt ?? now,
        updatedAt: now,
      });
      this.store.appendAudit({
        actorAccountId: accountId,
        actorDeviceId: computeDeviceId(body.bundle),
        action: 'account_joined_via_signed_offer',
        targetId: accountId,
        metaJson: JSON.stringify({ inviteId: invite.inviteId, membershipId, role: invite.offer.role }),
        createdAt: now,
      });
      this.options.onControlStateUpdated?.(nextState);

      const sessionToken = this.store.createTeamSession(accountId, computeDeviceId(body.bundle));
      writeJson(res, 200, {
        status: 'admitted',
        accountId,
        membershipId,
        sessionToken,
        controlLog: this.store.getControlLog(),
      });
      return;
    }

    // One-time login challenge for device-key possession proof during existing-device password login
    if (method === 'GET' && pathname === '/mesh/v1/team/login-challenge') {
      const challenge = crypto.randomBytes(24).toString('hex');
      if (this.loginChallenges.size >= 4096) {
        const nowMs = Date.now();
        for (const [k, v] of this.loginChallenges) {
          if (nowMs >= v.expiresAt) this.loginChallenges.delete(k);
        }
      }
      this.loginChallenges.set(challenge, { expiresAt: Date.now() + 60_000 });
      writeJson(res, 200, { challenge, expiresInMs: 60_000 });
      return;
    }

    // Team Password Login (Layer 1 auth ONLY — existing device MUST prove private-key possession via challenge signature!)
    if (method === 'POST' && pathname === '/mesh/v1/team/login') {
      const body = parseJsonBuffer<{
        email: string;
        password: string;
        deviceName?: string;
        deviceClass?: 'personal' | 'headless-host' | 'browser';
        bundle?: DevicePublicKeyBundle;
        proof?: { signProof: string; transportProof: string };
        challenge?: string;
        challengeSignature?: string;
      }>(rawBody);
      const clientKey = `${req.socket.remoteAddress ?? 'unknown'}:${String(body.email ?? '').trim().toLowerCase()}`;
      if (!this.checkLoginRateLimit(clientKey)) {
        writeJson(res, 429, { error: 'too_many_login_attempts' });
        return;
      }
      const acc = this.store.getTeamAccountByEmail(body.email ?? '');
      if (!acc || acc.status !== 'active' || !verifyAccountPassword(body.password ?? '', acc.passwordHash)) {
        this.recordLoginFailure(clientKey);
        writeJson(res, 401, { error: 'invalid_credentials' });
        return;
      }

      if (body.bundle) {
        const deviceId = computeDeviceId(body.bundle);
        const existingDev = state.devices.get(deviceId);
        if (existingDev && existingDev.active && existingDev.accountId === acc.accountId) {
          // MUST verify fresh challenge signature proving private key possession (never trust public bundle alone!)
          const chal = typeof body.challenge === 'string' ? this.loginChallenges.get(body.challenge) : undefined;
          if (!chal || Date.now() >= chal.expiresAt || typeof body.challengeSignature !== 'string') {
            this.recordLoginFailure(clientKey);
            writeJson(res, 401, { error: 'device_challenge_required' });
            return;
          }
          this.loginChallenges.delete(body.challenge!);
          const chalBody = encodeCanonicalCbor({
            challenge: body.challenge!,
            deviceId,
            networkId: state.networkId,
          });
          if (
            !verifyDomainMessage(
              TEAM_LOGIN_CHALLENGE_DOMAIN,
              chalBody,
              body.challengeSignature,
              existingDev.bundle.signPk
            )
          ) {
            this.recordLoginFailure(clientKey);
            writeJson(res, 401, { error: 'invalid_device_challenge_signature' });
            return;
          }
          const sessionToken = this.store.createTeamSession(acc.accountId, deviceId);
          writeJson(res, 200, {
            status: 'authenticated',
            accountId: acc.accountId,
            membershipId: acc.membershipId,
            sessionToken,
          });
          return;
        }
        // New device: NEVER silently bind from password alone -> queue 6-digit approval for existing device!
        const approvalId = `dev_${crypto.randomBytes(8).toString('hex')}`;
        const verificationCode = String(crypto.randomInt(100_000, 999_999));
        this.store.savePendingApproval({
          approvalId,
          kind: 'second_device',
          accountId: acc.accountId,
          verificationCode,
          payload: {
            deviceName: body.deviceName ?? 'New Device',
            deviceClass: body.deviceClass ?? 'personal',
            bundle: body.bundle,
            proof: body.proof,
          },
          status: 'pending',
          createdAt: Date.now(),
          expiresAt: Date.now() + 10 * 60 * 1000,
        });
        writeJson(res, 202, {
          status: 'awaiting_existing_device_approval',
          approvalId,
          verificationCode,
          accountId: acc.accountId,
          membershipId: acc.membershipId,
        });
        return;
      }

      const sessionToken = this.store.createTeamSession(acc.accountId);
      writeJson(res, 200, {
        status: 'authenticated',
        accountId: acc.accountId,
        membershipId: acc.membershipId,
        sessionToken,
      });
      return;
    }

    // List pending approvals (strip sensitive passwordHash before returning!)
    if (method === 'GET' && pathname === '/mesh/v1/team/approvals') {
      const auth = this.authenticateDeviceRequest(req, pathname, search, rawBody);
      if (!auth) {
        writeJson(res, 401, { error: 'unauthorized' });
        return;
      }
      const rawApprovals =
        auth.role === 'owner' || auth.role === 'admin'
          ? this.store.listPendingApprovals()
          : this.store.listPendingApprovals({ accountId: auth.accountId, kind: 'second_device' });
      const approvals = rawApprovals.map((apr) => {
        const sanitizedPayload = { ...apr.payload };
        delete sanitizedPayload.passwordHash;
        return { ...apr, payload: sanitizedPayload };
      });
      writeJson(res, 200, { approvals });
      return;
    }

    // Suspend / Unsuspend account (Admin / Owner)
    if (method === 'POST' && pathname === '/mesh/v1/team/accounts/suspend') {
      if (this.role !== 'primary') {
        writeJson(res, 403, { error: 'center_not_primary' });
        return;
      }
      const auth = this.authenticateDeviceRequest(req, pathname, search, rawBody);
      if (!auth || (auth.role !== 'owner' && auth.role !== 'admin')) {
        writeJson(res, 403, { error: 'requires_admin' });
        return;
      }
      const body = parseJsonBuffer<{ accountId: string; suspended: boolean }>(rawBody);
      const target = this.store.getTeamAccountById(body.accountId);
      if (!target) {
        writeJson(res, 404, { error: 'account_not_found' });
        return;
      }
      if (target.role === 'owner' || (target.role === 'admin' && auth.role !== 'owner')) {
        writeJson(res, 403, { error: 'cannot_suspend_target_role' });
        return;
      }
      const nextStatus = body.suspended ? 'suspended' : 'active';
      this.store.upsertTeamAccount({ ...target, status: nextStatus, updatedAt: Date.now() });
      if (body.suspended) {
        this.store.revokeTeamSessionsForAccount(target.accountId);
        for (const dev of state.devices.values()) {
          if (dev.accountId === target.accountId) {
            this.relayServer?.disconnectDevice(dev.deviceId, 'account_suspended');
            this.options.onDeviceRevokedOrSuspended?.(dev.deviceId, 'account_suspended');
          }
        }
      }
      this.store.appendAudit({
        actorAccountId: auth.accountId,
        actorDeviceId: auth.deviceId,
        action: body.suspended ? 'account_suspended' : 'account_unsuspended',
        targetId: target.accountId,
        metaJson: '{}',
        createdAt: Date.now(),
      });
      writeJson(res, 200, { ok: true, status: nextStatus });
      return;
    }

    // Audit Log (metadata only, zero private content)
    if (method === 'GET' && pathname === '/mesh/v1/team/audit') {
      const auth = this.authenticateDeviceRequest(req, pathname, search, rawBody);
      if (!auth || (auth.role !== 'owner' && auth.role !== 'admin')) {
        writeJson(res, 403, { error: 'requires_admin' });
        return;
      }
      writeJson(res, 200, { entries: this.store.listAuditLog(200) });
      return;
    }

    // Export Protected Backup (control log + sanitized metadata + owner-encrypted auth store; never plaintext passwordHash!)
    if (method === 'POST' && pathname === '/mesh/v1/team/backup/export') {
      const auth = this.authenticateDeviceRequest(req, pathname, search, rawBody);
      if (!auth || auth.role !== 'owner') {
        writeJson(res, 403, { error: 'requires_owner' });
        return;
      }
      const ownerDev = state.devices.get(auth.deviceId);
      const rawAccounts = this.store.listTeamAccounts();
      const sanitizedAccounts = rawAccounts.map(({ passwordHash: _omitted, ...meta }) => meta);
      const sealedAuthStore = ownerDev
        ? sealToDevicePublicBundle(
            ownerDev.bundle,
            Buffer.from(JSON.stringify(rawAccounts), 'utf8'),
            Buffer.from(`lodynest-mesh/team-backup/v1\0${state.networkId}`, 'utf8')
          )
        : undefined;
      writeJson(res, 200, {
        version: 1,
        exportedAt: Date.now(),
        networkId: state.networkId,
        controlTerm: state.controlTerm,
        latestSeq: state.latestSeq,
        controlLog: this.store.getControlLog(),
        teamAccounts: sanitizedAccounts,
        ...(sealedAuthStore ? { sealedAuthStore } : {}),
      });
      return;
    }

    // Failover / Recovery Promotion: strictly authenticated Owner on standby/recovery-readonly, verifying ALL revocations & local center keys!
    if (method === 'POST' && pathname === '/mesh/v1/team/failover/promote') {
      if (this.role === 'primary') {
        writeJson(res, 409, { error: 'center_already_primary' });
        return;
      }
      const auth = this.authenticateDeviceRequest(req, pathname, search, rawBody);
      if (!auth || auth.role !== 'owner') {
        writeJson(res, 403, { error: 'requires_owner' });
        return;
      }
      const body = parseJsonBuffer<{
        peerLogs?: SignedControlRecord[][];
        rotateRecord: SignedControlRecord;
      }>(rawBody);
      if (!body.rotateRecord || body.rotateRecord.opTag !== MeshOpTag.RotateCenterTerm) {
        writeJson(res, 400, { error: 'missing_rotate_center_term_record' });
        return;
      }
      const reconciled = reconcileRecoveryLog({
        backupRecords: this.store.getControlLog(),
        peerLogs: body.peerLogs ?? [],
      });
      const candidateLog = [...reconciled.mergedRecords, body.rotateRecord];
      const hw = this.store.getHighWaterMark(reconciled.mergedState.networkId);
      const promotedState = verifyControlLog(candidateLog, hw ?? undefined);

      if (
        promotedState.centerDeviceId !== this.options.centerSecret.deviceId ||
        promotedState.centerPublicKey !== this.options.centerSecret.publicBundle.signPk
      ) {
        writeJson(res, 409, { error: 'rotate_target_center_mismatch' });
        return;
      }

      // Ensure ALL merged revocations (devices, memberships, AND grants) remain revoked in promotedState!
      for (const devId of reconciled.allRevokedDeviceIds) {
        if (!promotedState.revokedDeviceIds.has(devId)) {
          writeJson(res, 409, { error: 'revocation_missing_in_rotate_record', deviceId: devId });
          return;
        }
      }
      for (const memId of reconciled.allRemovedMembershipIds) {
        if (!promotedState.removedMembershipIds.has(memId)) {
          writeJson(res, 409, { error: 'removed_membership_missing_in_rotate_record', membershipId: memId });
          return;
        }
      }
      for (const grantId of reconciled.allRevokedGrantIds) {
        if (!promotedState.revokedGrantIds.has(grantId)) {
          writeJson(res, 409, { error: 'revoked_grant_missing_in_rotate_record', grantId });
          return;
        }
      }

      this.store.replaceControlLog(candidateLog);
      this.store.saveHighWaterMark(createHighWaterMark(promotedState));
      this.verifiedState = promotedState;
      this.role = 'primary';
      this.ensureUpgradeServers(promotedState);
      this.options.onControlStateUpdated?.(promotedState);
      writeJson(res, 200, {
        ok: true,
        role: this.role,
        controlTerm: promotedState.controlTerm,
        latestSeq: promotedState.latestSeq,
      });
      return;
    }

    writeJson(res, 404, { error: 'team_route_not_found' });
  }

  private hasOwnerSignedReplicaEnvelope(resourceId: string, recipientDeviceId: string): boolean {
    const owner = this.store.getReplicaResourceOwner(resourceId);
    if (!owner || !this.verifiedState) return false;
    const envs = this.store.getReplicaEnvelopesForDevice(recipientDeviceId, resourceId);
    for (const env of envs) {
      const senderDev = this.verifiedState.devices.get(env.senderDeviceId);
      if (senderDev && senderDev.accountId === owner.ownerAccountId) {
        return true;
      }
    }
    return false;
  }

  private async handleReplicaRoute(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    method: string,
    pathname: string,
    search: string,
    rawBody: Buffer
  ): Promise<void> {
    const auth = this.authenticateDeviceRequest(req, pathname, search, rawBody);
    if (!auth || !this.verifiedState) {
      writeJson(res, 401, { error: 'unauthorized' });
      return;
    }

    if (method === 'POST' && pathname === '/mesh/v1/replica/envelopes') {
      const body = parseJsonBuffer<{ envelopes: WrappedSessionKeyEnvelope[] }>(rawBody);
      for (const env of body.envelopes ?? []) {
        if (env.senderDeviceId !== auth.deviceId) {
          writeJson(res, 403, { error: 'envelope_sender_mismatch' });
          return;
        }
        if (!this.store.claimOrVerifyReplicaOwner(env.resourceId, auth.accountId, auth.deviceId)) {
          writeJson(res, 403, { error: 'replica_owner_mismatch' });
          return;
        }
        this.store.putReplicaEnvelope(env);
      }
      writeJson(res, 200, { ok: true, count: (body.envelopes ?? []).length });
      return;
    }

    if (method === 'GET' && pathname === '/mesh/v1/replica/envelopes') {
      const resourceId = new URL(req.url ?? '/', 'https://localhost').searchParams.get('resourceId') ?? undefined;
      const envelopes = this.store.getReplicaEnvelopesForDevice(auth.deviceId, resourceId).filter((env) => {
        const owner = this.store.getReplicaResourceOwner(env.resourceId);
        if (!owner) return false;
        const senderDev = this.verifiedState?.devices.get(env.senderDeviceId);
        return Boolean(senderDev && senderDev.accountId === owner.ownerAccountId);
      });
      writeJson(res, 200, { envelopes });
      return;
    }

    if (method === 'POST' && pathname === '/mesh/v1/replica/records') {
      const body = parseJsonBuffer<{ record: EncryptedReplicaRecord }>(rawBody);
      if (!body.record || body.record.senderDeviceId !== auth.deviceId) {
        writeJson(res, 403, { error: 'record_sender_mismatch' });
        return;
      }
      if (!this.store.claimOrVerifyReplicaOwner(body.record.resourceId, auth.accountId, auth.deviceId)) {
        writeJson(res, 403, { error: 'replica_owner_mismatch' });
        return;
      }
      this.store.putReplicaRecord(body.record);
      writeJson(res, 200, { ok: true });
      return;
    }

    if (method === 'GET' && pathname.startsWith('/mesh/v1/replica/records/')) {
      const resourceId = decodeURIComponent(pathname.slice('/mesh/v1/replica/records/'.length));
      // Enforce replica ACL: requester MUST hold an owner-issued wrapped K_session envelope for this resourceId!
      if (!this.hasOwnerSignedReplicaEnvelope(resourceId, auth.deviceId)) {
        writeJson(res, 403, { error: 'replica_access_denied' });
        return;
      }
      const records = this.store.getReplicaRecords(resourceId);
      writeJson(res, 200, { resourceId, records });
      return;
    }

    if (method === 'POST' && pathname === '/mesh/v1/replica/attachments') {
      const body = parseJsonBuffer<{ attachment: EncryptedAttachmentPayload }>(rawBody);
      if (
        !body.attachment ||
        body.attachment.senderDeviceId !== auth.deviceId ||
        typeof body.attachment.signature !== 'string' ||
        body.attachment.signature.length === 0
      ) {
        writeJson(res, 403, { error: 'attachment_sender_or_signature_invalid' });
        return;
      }
      if (!this.store.claimOrVerifyReplicaOwner(body.attachment.resourceId, auth.accountId, auth.deviceId)) {
        writeJson(res, 403, { error: 'replica_owner_mismatch' });
        return;
      }
      this.store.putReplicaAttachment(body.attachment);
      writeJson(res, 200, { ok: true });
      return;
    }

    if (method === 'GET' && pathname.startsWith('/mesh/v1/replica/attachments/')) {
      const rest = pathname.slice('/mesh/v1/replica/attachments/'.length).split('/');
      const resourceId = decodeURIComponent(rest[0] ?? '');
      const attachmentId = decodeURIComponent(rest[1] ?? '');
      if (!this.hasOwnerSignedReplicaEnvelope(resourceId, auth.deviceId)) {
        writeJson(res, 403, { error: 'replica_access_denied' });
        return;
      }
      const att = this.store.getReplicaAttachment(resourceId, attachmentId);
      if (!att) {
        writeJson(res, 404, { error: 'attachment_not_found' });
        return;
      }
      writeJson(res, 200, { attachment: att });
      return;
    }

    writeJson(res, 404, { error: 'replica_route_not_found' });
  }
}
