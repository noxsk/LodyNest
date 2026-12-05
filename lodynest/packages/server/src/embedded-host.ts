import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import type http from 'node:http';
import { createBlobEdgeHandler } from '../../blob-edge/src/index.ts';
import {
  encodeBootstrapUri,
  generateServerLeafCert,
} from '../../pki/src/index.ts';
import {
  createE2eeStreamAdmissionHook,
  createStreamsHttpHandler,
  SqliteDurableStreamsEngine,
} from '../../streams-gateway/src/index.ts';
import {
  createInvite,
  getServerPaths,
  initServerState,
  loadServerState,
  resolveServerDataDir,
  type InviteRecord,
  type ServerConfig,
} from './config.ts';
import {
  createConvexHttpForwarder,
  createConvexSessionVerifier,
} from './convex-auth-bridge.ts';
import {
  deployConvexBundleIfNeeded,
  type DeployConvexBundleResult,
} from './convex-deployer.ts';
import {
  startLodyNestGateway,
  type NodeHttpRequestHandler,
  type RunningGateway,
} from './gateway.ts';
import {
  discoverLocalNetworkEndpoints,
  formatHttpsOrigin,
  isBareIpHost,
  type DiscoveredServerEndpoint,
} from './network.ts';
import {
  buildConvexBackendEnv,
  buildConvexBackendProcessSpec,
  buildIrohRelayProcessSpec,
  ensureConvexBackendBinary,
  generateConvexAdminKey,
  resolveConvexBackendTarget,
  syncConvexEnvironmentVariables,
  type DownloadProgressInfo,
} from './runtime-downloader.ts';
import {
  ManagedProcessSupervisor,
  type ManagedProcessSpec,
  type ManagedProcessStatus,
} from './runtimes.ts';

export type HostLifecycleStatus = 'stopped' | 'starting' | 'running' | 'stopping' | 'error';

export type HostPhase =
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

export interface HostAgentSnapshot {
  enabled: boolean;
  state: 'stopped' | 'bootstrapping' | 'running' | 'missing' | 'failed';
  machineName: string;
  pid: number | null;
  dataDir: string;
  lastError?: string;
}

export interface HostControllerSnapshot {
  status: HostLifecycleStatus;
  phase: HostPhase;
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
  endpoints: DiscoveredServerEndpoint[];
  adminEmail: string | null;
  initialAdminPassword: string | null;
  invites: InviteRecord[];
  downloadProgress: DownloadProgressInfo | null;
  convexDeployed: boolean;
  convexBinaryPath: string | null;
  agent: HostAgentSnapshot;
  runtimes: ManagedProcessStatus[];
  error: string | null;
}

export interface StartHostControllerOptions {
  dataDir?: string;
  /** Listen port for the single-origin HTTPS gateway (defaults to saved config or 8443). */
  port?: number;
  /** Optional server display name (defaults to saved config or hostname). */
  name?: string;
  /** Optional explicit public IP or host (defaults to auto-discovered LAN / Tailscale IP). */
  publicIp?: string;
  /** Optional explicit domain name. */
  domain?: string;
  /** Optional explicit admin email used on first init. */
  adminEmail?: string;
  /** Optional explicit admin password used on first init. */
  adminPassword?: string;
  /** Directory containing pre-built Web SPA (`index.html`). */
  webDistDir?: string;
  /** Explicit path to pre-built `convex-deploy-bundle.json.br`. */
  convexBundlePath?: string;
  /** Whether to auto-download `convex-local-backend` when absent (default `true`). */
  autoDownloadConvex?: boolean;
  /** Optional custom fetch implementation for binary download (e.g. Electron `net.fetch`). */
  downloadFetchImpl?: typeof fetch;
  /** Whether to automatically run this machine as an online Cloud Agent Host (default `true`). */
  withLocalAgent?: boolean;
  /** Path to compiled upstream Cloud CLI entry (`index.js`). */
  cloudCliEntry?: string;
  /** Executable used to launch `cloudCliEntry` (defaults to `process.execPath`). */
  cloudCliExecPath?: string;
  /** Extra environment variables for the embedded Cloud CLI (e.g. `ELECTRON_RUN_AS_NODE=1`). */
  cloudCliExtraEnv?: Record<string, string | undefined>;
  /** Machine name advertised by the embedded local Agent Host (defaults to OS hostname). */
  machineName?: string;
  /** Optional Tailscale preview proxy HTTP handler. */
  previewProxyHandler?: NodeHttpRequestHandler;
  /** Optional Tailscale preview proxy WebSocket upgrade handler. */
  previewProxyUpgrade?: (req: http.IncomingMessage, socket: Duplex, head: Buffer) => boolean;
  /** Optional extra supervised processes (e.g. `derper`). */
  extraProcesses?: readonly ManagedProcessSpec[];
  /** Optional callback fired whenever host status or progress changes. */
  onStateChange?: (snapshot: HostControllerSnapshot) => void;
  /** Optional log sink. */
  onLog?: (level: 'info' | 'warn' | 'error', message: string) => void;
}

interface HostAgentAuthRecord {
  token: string;
  keyId: string;
  userId?: string;
  email: string;
  workspaceId?: string;
  createdAt: string;
}

function allocateLoopbackPort(preferredPort: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once('error', () => {
      const fallback = net.createServer();
      fallback.unref();
      fallback.once('error', reject);
      fallback.listen(0, '127.0.0.1', () => {
        const addr = fallback.address();
        const port = addr && typeof addr === 'object' ? addr.port : 0;
        fallback.close(() => resolve(port));
      });
    });
    server.listen(preferredPort, '127.0.0.1', () => {
      server.close(() => resolve(preferredPort));
    });
  });
}

function parseCertSans(pem: string): { ips: Set<string>; dns: Set<string> } {
  const x509 = new crypto.X509Certificate(pem);
  const ips = new Set<string>();
  const dns = new Set<string>();
  const raw = x509.subjectAltName ?? '';
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (trimmed.startsWith('IP Address:')) {
      ips.add(trimmed.slice('IP Address:'.length).trim());
    } else if (trimmed.startsWith('DNS:')) {
      dns.add(trimmed.slice('DNS:'.length).trim().toLowerCase());
    }
  }
  return { ips, dns };
}

function sanitizeWorkspaceSlug(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug.length >= 2 ? slug : 'lodynest-home';
}

function extractCookies(setCookie: string | string[] | undefined): string[] {
  if (!setCookie) return [];
  const arr = Array.isArray(setCookie) ? setCookie : [setCookie];
  return arr
    .map((entry) => entry.split(';')[0]?.trim() ?? '')
    .filter((pair) => pair.includes('='));
}

function pinnedLocalHttpsJson(input: {
  port: number;
  caCertPem: string;
  pathname: string;
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
}): Promise<{ status: number; cookies: string[]; body: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const origin = `https://127.0.0.1:${input.port}`;
    const payload = input.body !== undefined ? JSON.stringify(input.body) : undefined;
    const headers: Record<string, string> = {
      Accept: 'application/json',
      Origin: origin,
      ...(payload !== undefined
        ? {
            'Content-Type': 'application/json',
            'Content-Length': String(Buffer.byteLength(payload)),
          }
        : {}),
      ...input.headers,
    };

    const req = https.request(
      {
        hostname: '127.0.0.1',
        port: input.port,
        path: input.pathname,
        method: input.method ?? (payload !== undefined ? 'POST' : 'GET'),
        headers,
        ca: input.caCertPem,
        rejectUnauthorized: true,
        timeout: input.timeoutMs ?? 15_000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let parsed: Record<string, unknown> = {};
          try {
            parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
          } catch {
            parsed = { raw: text };
          }
          resolve({
            status: res.statusCode ?? 0,
            cookies: extractCookies(res.headers['set-cookie']),
            body: parsed,
          });
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error(`Local HTTPS request ${input.pathname} timed out`)));
    req.on('error', reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

/**
 * Reconciles the persisted server Leaf certificate & config with current LAN + Tailscale IPs
 * while strictly preserving the existing Root CA & SPKI fingerprint pin.
 */
function reconcileLeafCertAndNetwork(options: {
  dataDir: string;
  portOverride?: number;
  nameOverride?: string;
  publicIpOverride?: string;
  domainOverride?: string;
}) {
  const loaded = loadServerState(options.dataDir);
  const paths = loaded.paths;
  const nextPort = options.portOverride ?? loaded.config.ports.publicPort;
  const nextName = options.nameOverride?.trim() || loaded.config.name;
  const nextDomain = options.domainOverride?.trim().toLowerCase() || loaded.config.domain;
  const explicitPublicIp = options.publicIpOverride?.trim() || undefined;

  const discovered = discoverLocalNetworkEndpoints({
    port: nextPort,
    publicIp: explicitPublicIp ?? (isBareIpHost(loaded.config.publicHost) && loaded.config.publicHost !== '127.0.0.1' ? loaded.config.publicHost : undefined),
    domain: nextDomain,
    caFingerprint: loaded.caFingerprint,
    serverName: nextName,
  });

  const existingSans = parseCertSans(loaded.fullchainPem);
  const desiredIps = new Set<string>(existingSans.ips);
  const desiredDns = new Set<string>(existingSans.dns);
  let needsRenewal = false;

  for (const ip of discovered.sanIps) {
    if (!desiredIps.has(ip)) {
      desiredIps.add(ip);
      needsRenewal = true;
    }
  }
  for (const dns of discovered.sanDns) {
    if (!desiredDns.has(dns)) {
      desiredDns.add(dns);
      needsRenewal = true;
    }
  }

  const nextPublicHost =
    nextDomain ??
    explicitPublicIp ??
    (loaded.config.publicHost !== '127.0.0.1' &&
    (desiredIps.has(loaded.config.publicHost) || desiredDns.has(loaded.config.publicHost.toLowerCase()))
      ? loaded.config.publicHost
      : discovered.primaryHost);

  const nextPublicOrigin = formatHttpsOrigin(nextPublicHost, nextPort);
  const nextTailscaleHost = discovered.tailscale.running
    ? (discovered.tailscale.ipv4 ?? discovered.tailscale.magicDnsName)
    : undefined;
  const nextTailscaleOrigin = nextTailscaleHost
    ? formatHttpsOrigin(nextTailscaleHost, nextPort)
    : loaded.config.tailscaleOrigin;

  let leafKeyPem = loaded.leafKeyPem;
  let fullchainPem = loaded.fullchainPem;

  if (needsRenewal) {
    const caKeyPem = fs.readFileSync(paths.caKeyPath, 'utf8');
    const renewed = generateServerLeafCert({
      caCertPem: loaded.caCertPem,
      caKeyPem,
      commonName: nextPublicHost,
      ips: Array.from(desiredIps),
      dnsNames: Array.from(desiredDns),
    });
    fs.writeFileSync(paths.leafKeyPath, renewed.keyPem, { encoding: 'utf8', mode: 0o600 });
    fs.writeFileSync(paths.leafCertPath, renewed.certPem, 'utf8');
    fs.writeFileSync(paths.fullchainPath, renewed.fullchainPem, 'utf8');
    leafKeyPem = renewed.keyPem;
    fullchainPem = renewed.fullchainPem;
  }

  const configChanged =
    nextPort !== loaded.config.ports.publicPort ||
    nextName !== loaded.config.name ||
    nextPublicHost !== loaded.config.publicHost ||
    nextPublicOrigin !== loaded.config.publicOrigin ||
    nextTailscaleOrigin !== loaded.config.tailscaleOrigin ||
    nextDomain !== loaded.config.domain;

  const nextConfig: ServerConfig = {
    ...loaded.config,
    name: nextName,
    publicHost: nextPublicHost,
    publicOrigin: nextPublicOrigin,
    ...(nextTailscaleOrigin ? { tailscaleOrigin: nextTailscaleOrigin } : {}),
    ...(nextDomain ? { domain: nextDomain } : {}),
    ports: {
      ...loaded.config.ports,
      publicPort: nextPort,
    },
  };
  if (configChanged) {
    fs.writeFileSync(paths.configPath, `${JSON.stringify(nextConfig, null, 2)}\n`, 'utf8');
  }

  const finalDiscovery = discoverLocalNetworkEndpoints({
    port: nextPort,
    publicIp: isBareIpHost(nextPublicHost) ? nextPublicHost : undefined,
    domain: nextDomain,
    tailscaleProbeOverride: discovered.tailscale,
    caFingerprint: loaded.caFingerprint,
    serverName: nextName,
  });

  const bootstrapUri = encodeBootstrapUri({
    url: nextPublicOrigin,
    caFingerprint: loaded.caFingerprint,
    ...(nextTailscaleOrigin && nextTailscaleOrigin !== nextPublicOrigin
      ? { tailscaleUrl: nextTailscaleOrigin }
      : {}),
    name: nextName,
  });

  return {
    paths,
    config: nextConfig,
    secrets: loaded.secrets,
    caCertPem: loaded.caCertPem,
    leafKeyPem,
    fullchainPem,
    caFingerprint: loaded.caFingerprint,
    bootstrapUri,
    renewedCert: needsRenewal,
    trustedOrigins: finalDiscovery.trustedOrigins,
    endpoints: finalDiscovery.endpoints,
  };
}

/**
 * Unified, process-owned LodyNest Hub + Local Agent Host Controller.
 *
 * Shared identically by both:
 * - Pure Terminal CLI (`lodynest host` & `lodynest server start`)
 * - Electron Desktop (`LodyNest.app` Built-in Server Mode)
 *
 * Strictly bound to the owning process lifecycle (starts on demand, tears down cleanly on exit).
 */
export class LodyNestHostController {
  private readonly defaultDataDir: string;
  private status: HostLifecycleStatus = 'stopped';
  private phase: HostPhase = 'stopped';
  private statusMessage = 'Server is stopped';
  private error: string | null = null;
  private downloadProgress: DownloadProgressInfo | null = null;

  private supervisor: ManagedProcessSupervisor | null = null;
  private gateway: RunningGateway | null = null;
  private streamsEngine: SqliteDurableStreamsEngine | null = null;
  private convexBinaryPath: string | null = null;
  private convexAdminKey: string | null = null;
  private activeConvexRpcPort: number | null = null;
  private activeConvexHttpPort: number | null = null;
  private activeTrustedOrigins: string[] = [];
  private activeEndpoints: DiscoveredServerEndpoint[] = [];
  private convexDeployed = false;
  private activePort = 8443;
  private activeDataDir: string;
  private activeMachineName = os.hostname();
  private agentEnabled = true;
  private agentState: HostAgentSnapshot['state'] = 'stopped';
  private agentLastError: string | undefined;
  private onStateChange: ((snapshot: HostControllerSnapshot) => void) | undefined;
  private onLog: ((level: 'info' | 'warn' | 'error', message: string) => void) | undefined;
  private startPromise: Promise<HostControllerSnapshot> | null = null;
  private stopPromise: Promise<void> | null = null;

  constructor(options?: {
    dataDir?: string;
    onStateChange?: (snapshot: HostControllerSnapshot) => void;
    onLog?: (level: 'info' | 'warn' | 'error', message: string) => void;
  }) {
    this.defaultDataDir = resolveServerDataDir(options?.dataDir);
    this.activeDataDir = this.defaultDataDir;
    this.onStateChange = options?.onStateChange;
    this.onLog = options?.onLog;
  }

  private emitChange(): void {
    try {
      this.onStateChange?.(this.getSnapshot());
    } catch {
      // Never allow UI listeners to crash server lifecycle
    }
  }

  private log(level: 'info' | 'warn' | 'error', message: string): void {
    this.onLog?.(level, message);
  }

  getHostAgentDir(dataDir: string = this.activeDataDir): string {
    return path.join(resolveServerDataDir(dataDir), 'agent');
  }

  /**
   * Resolves a POSIX-safe `LODY_DATA_DIR` for the embedded Cloud Agent CLI.
   * macOS/Linux `sockaddr_un.sun_path` caps Unix sockets at 103 bytes
   * (`<LODY_DATA_DIR>/run/lody-loro-data-plane.sock`). When the server data dir is
   * deeply nested (e.g. long username or macOS `/var/folders/...` temp dir), we
   * mount an owner-only (`0700`) short symlink pointing to `<serverDir>/agent`.
   */
  private resolveSafeAgentDataDir(realAgentDir: string): string {
    fs.mkdirSync(realAgentDir, { recursive: true, mode: 0o700 });
    if (process.platform === 'win32') {
      return realAgentDir;
    }
    const probeSocketLen = Buffer.byteLength(
      path.join(realAgentDir, 'run', 'lody-loro-data-plane.sock'),
      'utf8'
    );
    if (probeSocketLen <= 98) {
      return realAgentDir;
    }
    const uid = typeof process.getuid === 'function' ? process.getuid() : 0;
    const baseRunDir = `/tmp/ln-${uid}`;
    fs.mkdirSync(baseRunDir, { recursive: true, mode: 0o700 });
    const st = fs.lstatSync(baseRunDir);
    if (st.isSymbolicLink() || (typeof process.getuid === 'function' && st.uid !== uid)) {
      throw new Error(`Refusing to use untrusted runtime directory ${baseRunDir}`);
    }
    fs.chmodSync(baseRunDir, 0o700);
    const hash = crypto.createHash('sha256').update(realAgentDir).digest('hex').slice(0, 10);
    const shortLink = path.join(baseRunDir, hash);
    try {
      const existing = fs.lstatSync(shortLink);
      if (existing.isSymbolicLink() && fs.readlinkSync(shortLink) === realAgentDir) {
        return shortLink;
      }
      fs.rmSync(shortLink, { recursive: true, force: true });
    } catch {
      // Link does not exist yet
    }
    fs.symlinkSync(realAgentDir, shortLink, 'dir');
    return shortLink;
  }

  getSnapshot(): HostControllerSnapshot {
    const paths = getServerPaths(this.activeDataDir);
    const initialized = fs.existsSync(paths.configPath);
    let serverName = os.hostname() || 'lodynest';
    let port = this.activePort;
    let listenHost = '0.0.0.0';
    let publicHost = '127.0.0.1';
    let publicOrigin: string | null = null;
    let caFingerprintHuman: string | null = null;
    let caFingerprintHex: string | null = null;
    let bootstrapUri: string | null = null;
    let adminEmail: string | null = null;
    let initialAdminPassword: string | null = null;
    let invites: InviteRecord[] = [];
    let endpoints = this.activeEndpoints;

    if (initialized) {
      try {
        const state = loadServerState(this.activeDataDir);
        serverName = state.config.name;
        port = this.gateway?.port ?? state.config.ports.publicPort;
        listenHost = state.config.listenHost;
        publicHost = state.config.publicHost;
        publicOrigin = state.config.publicOrigin;
        caFingerprintHuman = state.caFingerprint.humanCode;
        caFingerprintHex = state.caFingerprint.hex;
        bootstrapUri = state.bootstrapUri;
        adminEmail = state.secrets.admin.email;
        initialAdminPassword = state.secrets.admin.initialPassword ?? null;
        invites = state.secrets.invites;
        if (endpoints.length === 0) {
          endpoints = discoverLocalNetworkEndpoints({
            port,
            publicIp: isBareIpHost(publicHost) ? publicHost : undefined,
            domain: state.config.domain,
            caFingerprint: state.caFingerprint,
            serverName,
          }).endpoints;
        }
      } catch {
        // Ignore transient read errors while initializing
      }
    }

    const runtimes = this.supervisor?.statuses() ?? [];
    const agentProc = runtimes.find((r) => r.name === 'local-agent-host');
    const resolvedAgentState: HostAgentSnapshot['state'] = agentProc
      ? agentProc.state === 'running'
        ? 'running'
        : agentProc.state === 'missing'
          ? 'missing'
          : agentProc.state === 'failed'
            ? 'failed'
            : this.agentState
      : this.agentState;

    return {
      status: this.status,
      phase: this.phase,
      statusMessage: this.statusMessage,
      dataDir: this.activeDataDir,
      initialized,
      serverName,
      port,
      listenHost,
      publicHost,
      publicOrigin,
      localOrigin: this.gateway ? `https://127.0.0.1:${this.gateway.port}` : null,
      caCertPath: initialized ? paths.caCertPath : null,
      caFingerprintHuman,
      caFingerprintHex,
      bootstrapUri,
      endpoints,
      adminEmail,
      initialAdminPassword,
      invites,
      downloadProgress: this.downloadProgress,
      convexDeployed: this.convexDeployed,
      convexBinaryPath: this.convexBinaryPath,
      agent: {
        enabled: this.agentEnabled,
        state: resolvedAgentState,
        machineName: this.activeMachineName,
        pid: agentProc?.pid ?? null,
        dataDir: this.getHostAgentDir(),
        ...(agentProc?.lastError || this.agentLastError
          ? { lastError: agentProc?.lastError ?? this.agentLastError }
          : {}),
      },
      runtimes,
      error: this.error,
    };
  }

  async start(options: StartHostControllerOptions = {}): Promise<HostControllerSnapshot> {
    if (this.status === 'running') {
      return this.getSnapshot();
    }
    if (this.startPromise) {
      return this.startPromise;
    }
    if (this.stopPromise) {
      await this.stopPromise;
    }

    if (options.onStateChange) this.onStateChange = options.onStateChange;
    if (options.onLog) this.onLog = options.onLog;

    this.startPromise = this.runStart(options).finally(() => {
      this.startPromise = null;
    });
    return this.startPromise;
  }

  private async runStart(options: StartHostControllerOptions): Promise<HostControllerSnapshot> {
    const dataDir = resolveServerDataDir(options.dataDir ?? this.defaultDataDir);
    this.activeDataDir = dataDir;
    this.agentEnabled = options.withLocalAgent !== false;
    this.activeMachineName = options.machineName?.trim() || os.hostname() || 'lodynest-host';
    this.agentState = 'stopped';
    this.agentLastError = undefined;
    this.error = null;
    this.downloadProgress = null;
    this.convexDeployed = false;
    this.status = 'starting';
    this.phase = 'initializing';
    this.statusMessage = 'Initializing LodyNest server & certificates…';
    this.emitChange();

    const paths = getServerPaths(dataDir);
    try {
      // 1. Auto-initialize PKI & secrets on first run
      if (!fs.existsSync(paths.configPath)) {
        initServerState({
          dataDir,
          publicIp: options.publicIp,
          port: options.port ?? 8443,
          domain: options.domain,
          name: options.name,
          adminEmail: options.adminEmail,
          adminPassword: options.adminPassword,
        });
      }

      // 2. Reconcile Leaf certificate SANs with live LAN + Tailscale interfaces
      const reconciled = reconcileLeafCertAndNetwork({
        dataDir,
        portOverride: options.port,
        nameOverride: options.name,
        publicIpOverride: options.publicIp,
        domainOverride: options.domain,
      });
      this.activePort = reconciled.config.ports.publicPort;
      this.activeTrustedOrigins = reconciled.trustedOrigins;
      this.activeEndpoints = reconciled.endpoints;

      // 3. Ensure `convex-local-backend` binary is present (auto-downloads on first run)
      this.phase = 'downloading-convex';
      this.statusMessage = 'Checking embedded Convex backend runtime…';
      this.emitChange();

      let convexBinary: string | null = null;
      try {
        convexBinary = await ensureConvexBackendBinary({
          paths: reconciled.paths,
          allowDownload: options.autoDownloadConvex !== false,
          fetchImpl: options.downloadFetchImpl,
          onStatus: (msg) => {
            this.statusMessage = msg;
            this.emitChange();
          },
          onProgress: (progress) => {
            this.downloadProgress = progress;
            this.emitChange();
          },
        });
      } catch (err) {
        if (options.autoDownloadConvex === false) {
          this.log(
            'warn',
            `[lodynest] Convex backend unavailable: ${err instanceof Error ? err.message : String(err)}`
          );
        } else {
          throw err;
        }
      }
      this.downloadProgress = null;
      this.convexBinaryPath = convexBinary;

      // 4. Allocate conflict-free loopback ports for Convex RPC/HTTP
      const convexRpcPort = await allocateLoopbackPort(reconciled.config.ports.convexRpcPort);
      const convexHttpPort = await allocateLoopbackPort(
        convexRpcPort === reconciled.config.ports.convexRpcPort
          ? reconciled.config.ports.convexHttpPort
          : convexRpcPort + 1
      );
      this.activeConvexRpcPort = convexRpcPort;
      this.activeConvexHttpPort = convexHttpPort;

      const runtimeConfig: ServerConfig = {
        ...reconciled.config,
        ports: {
          ...reconciled.config.ports,
          convexRpcPort,
          convexHttpPort,
        },
      };

      const supervisor = new ManagedProcessSupervisor();
      this.supervisor = supervisor;

      if (convexBinary) {
        this.phase = 'starting-convex';
        this.statusMessage = 'Starting embedded Convex SQLite backend…';
        this.emitChange();
        supervisor.register(
          buildConvexBackendProcessSpec({
            binaryPath: convexBinary,
            paths: reconciled.paths,
            config: runtimeConfig,
            secrets: reconciled.secrets,
            trustedOrigins: this.activeTrustedOrigins,
          })
        );
      }

      if (reconciled.config.irohEnabled) {
        supervisor.register(
          buildIrohRelayProcessSpec({ port: reconciled.config.ports.irohRelayPort })
        );
      }
      for (const extra of options.extraProcesses ?? []) {
        supervisor.register(extra);
      }

      supervisor.startAll();

      // 5. Sync Convex environment variables & auto-deploy pre-built Convex functions bundle
      if (convexBinary) {
        const adminKey = generateConvexAdminKey({
          binaryPath: convexBinary,
          instanceName: reconciled.secrets.convexInstanceName,
          instanceSecret: reconciled.secrets.convexInstanceSecret,
        });
        this.convexAdminKey = adminKey;

        this.phase = 'deploying-convex';
        this.statusMessage = 'Syncing Convex runtime secrets & origins…';
        this.emitChange();

        await syncConvexEnvironmentVariables({
          convexRpcPort,
          adminKey,
          env: buildConvexBackendEnv({
            config: runtimeConfig,
            secrets: reconciled.secrets,
            bootstrapInviteCode: reconciled.secrets.invites[0]?.code,
            trustedOrigins: this.activeTrustedOrigins,
          }),
        });

        let deployRes: DeployConvexBundleResult | null = null;
        try {
          deployRes = await deployConvexBundleIfNeeded({
            convexRpcPort,
            convexHttpPort,
            adminKey,
            convexDataDir: reconciled.paths.convexDataDir,
            bundlePath: options.convexBundlePath,
            onStatus: (msg) => {
              this.statusMessage = msg;
              this.emitChange();
            },
          });
          this.convexDeployed = true;
          this.log(
            'info',
            `[lodynest] Convex backend ready (${deployRes.skipped ? 'up-to-date' : `deployed ${deployRes.moduleCount} modules`})`
          );
        } catch (err) {
          this.log(
            'warn',
            `[lodynest] Convex auto-deploy skipped/failed: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      }

      // 6. Start in-process Streams, Blob Edge & Single-Origin HTTP/2 HTTPS Gateway
      this.phase = 'starting-gateway';
      this.statusMessage = 'Starting single-origin HTTPS/HTTP2 gateway…';
      this.emitChange();

      const streamsDbPath = path.join(reconciled.paths.streamsDataDir, 'lodynest-streams.sqlite');
      const streamsEngine = new SqliteDurableStreamsEngine(streamsDbPath);
      this.streamsEngine = streamsEngine;

      const streamsHandler = createStreamsHttpHandler({
        engine: streamsEngine,
        jwtPublicKeyPem: reconciled.secrets.streamsJwtPublicKeyPem,
        admissionHook: createE2eeStreamAdmissionHook(streamsEngine),
      });
      const blobEdgeHandler = createBlobEdgeHandler({
        blobsDir: reconciled.paths.blobsDataDir,
        jwtPublicKeyPem: reconciled.secrets.streamsJwtPublicKeyPem,
        verifySessionToken: createConvexSessionVerifier({
          convexHttpPort,
        }),
        onMachinePairingClaim: createConvexHttpForwarder(convexHttpPort),
      });

      const gateway = await startLodyNestGateway({
        config: runtimeConfig,
        caCertPem: reconciled.caCertPem,
        leafKeyPem: reconciled.leafKeyPem,
        fullchainPem: reconciled.fullchainPem,
        caFingerprint: reconciled.caFingerprint,
        bootstrapUri: reconciled.bootstrapUri,
        listenPort: runtimeConfig.ports.publicPort,
        upstreams: {
          convexRpcPort,
          convexHttpPort,
          webDistDir: options.webDistDir,
        },
        streamsHandler,
        blobEdgeHandler,
        previewProxyHandler: options.previewProxyHandler,
        previewProxyUpgrade: options.previewProxyUpgrade,
        getRuntimeStatuses: () => supervisor.statuses(),
      });
      this.gateway = gateway;
      this.activePort = gateway.port;

      // 7. Auto-bootstrap local admin account + start embedded Cloud Agent Host (this machine online!)
      if (this.agentEnabled) {
        await this.bootstrapAndStartLocalAgent({
          port: gateway.port,
          paths: reconciled.paths,
          config: runtimeConfig,
          caCertPem: reconciled.caCertPem,
          adminEmail: reconciled.secrets.admin.email,
          adminPassword: options.adminPassword ?? reconciled.secrets.admin.initialPassword,
          bootstrapInviteCode: reconciled.secrets.invites[0]?.code,
          cloudCliEntry: options.cloudCliEntry,
          cloudCliExecPath: options.cloudCliExecPath,
          cloudCliExtraEnv: options.cloudCliExtraEnv,
          machineName: this.activeMachineName,
        });
      }

      this.status = 'running';
      this.phase = 'running';
      this.statusMessage = `Running on ${reconciled.config.publicOrigin}`;
      this.emitChange();
      return this.getSnapshot();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.error = msg;
      this.status = 'error';
      this.phase = 'error';
      this.statusMessage = msg;
      this.log('error', `[lodynest] Failed to start embedded host: ${msg}`);
      await this.cleanupResources();
      this.emitChange();
      throw err;
    }
  }

  private async bootstrapAndStartLocalAgent(input: {
    port: number;
    paths: ReturnType<typeof getServerPaths>;
    config: ServerConfig;
    caCertPem: string;
    adminEmail: string;
    adminPassword?: string;
    bootstrapInviteCode?: string;
    cloudCliEntry?: string;
    cloudCliExecPath?: string;
    cloudCliExtraEnv?: Record<string, string | undefined>;
    machineName: string;
  }): Promise<void> {
    if (!input.cloudCliEntry || !fs.existsSync(input.cloudCliEntry)) {
      this.agentState = 'missing';
      this.agentLastError =
        'Embedded Cloud CLI bundle not found; server is running without a local Agent Host.';
      this.log('warn', `[lodynest] ${this.agentLastError}`);
      return;
    }
    if (!this.convexDeployed) {
      this.agentState = 'failed';
      this.agentLastError = 'Convex backend is not deployed; cannot bootstrap local Agent Host.';
      this.log('warn', `[lodynest] ${this.agentLastError}`);
      return;
    }

    this.phase = 'bootstrapping-agent';
    this.agentState = 'bootstrapping';
    this.statusMessage = 'Connecting this device as an online Agent Host…';
    this.emitChange();

    const hostAgentDir = this.getHostAgentDir();
    const hostAgentDataDir = this.resolveSafeAgentDataDir(hostAgentDir);
    const authFilePath = path.join(hostAgentDir, 'cli-auth.json');
    fs.mkdirSync(hostAgentDir, { recursive: true, mode: 0o700 });

    try {
      let authRecord: HostAgentAuthRecord | null = null;
      if (fs.existsSync(authFilePath)) {
        try {
          const cached = JSON.parse(fs.readFileSync(authFilePath, 'utf8')) as HostAgentAuthRecord;
          if (cached?.token) {
            const check = await pinnedLocalHttpsJson({
              port: input.port,
              caCertPem: input.caCertPem,
              pathname: '/api/query',
              method: 'POST',
              body: {
                path: 'deviceAuth:validateCliToken',
                args: { token: cached.token },
              },
            });
            if (check.status === 200 && check.body.valid === true) {
              authRecord = cached;
            }
          }
        } catch {
          // Will re-mint token below
        }
      }

      if (!authRecord) {
        if (!input.adminPassword) {
          throw new Error(
            'Admin bootstrap password unavailable. Sign in via "lodynest cloud login" or re-initialize server.'
          );
        }

        // Try sign-in first; on brand-new server DB sign-up with bootstrap invite
        let authRes = await pinnedLocalHttpsJson({
          port: input.port,
          caCertPem: input.caCertPem,
          pathname: '/api/auth/sign-in/email',
          method: 'POST',
          body: {
            email: input.adminEmail,
            password: input.adminPassword,
            rememberMe: true,
          },
        });

        if (authRes.status < 200 || authRes.status >= 300) {
          authRes = await pinnedLocalHttpsJson({
            port: input.port,
            caCertPem: input.caCertPem,
            pathname: '/api/auth/sign-up/email',
            method: 'POST',
            headers: input.bootstrapInviteCode
              ? { 'x-lodynest-invite-code': input.bootstrapInviteCode }
              : undefined,
            body: {
              name: input.config.name,
              email: input.adminEmail,
              password: input.adminPassword,
            },
          });
        }

        if (authRes.status < 200 || authRes.status >= 300) {
          throw new Error(
            `Local admin auth failed (HTTP ${authRes.status}): ${JSON.stringify(authRes.body).slice(0, 300)}`
          );
        }

        const cookieHeader = authRes.cookies.join('; ');
        const sessionToken =
          typeof authRes.body.token === 'string' ? authRes.body.token : undefined;
        const sessionHeaders: Record<string, string> = {};
        if (cookieHeader) sessionHeaders.Cookie = cookieHeader;
        if (sessionToken) sessionHeaders.Authorization = `Bearer ${sessionToken}`;

        // Ensure admin owns at least one organization/workspace
        let workspaceId: string | undefined;
        const orgListRes = await pinnedLocalHttpsJson({
          port: input.port,
          caCertPem: input.caCertPem,
          pathname: '/api/auth/organization/list',
          method: 'GET',
          headers: sessionHeaders,
        });
        const orgList = Array.isArray(orgListRes.body)
          ? (orgListRes.body as Array<{ id?: string }>)
          : Array.isArray((orgListRes.body as { organizations?: unknown }).organizations)
            ? ((orgListRes.body as { organizations: Array<{ id?: string }> }).organizations)
            : [];

        if (orgList.length > 0 && orgList[0]?.id) {
          workspaceId = orgList[0].id;
        } else {
          const slug = sanitizeWorkspaceSlug(input.config.name);
          const createdOrg = await pinnedLocalHttpsJson({
            port: input.port,
            caCertPem: input.caCertPem,
            pathname: '/api/auth/organization/create',
            method: 'POST',
            headers: sessionHeaders,
            body: {
              name: input.config.name,
              slug,
            },
          });
          if (typeof createdOrg.body.id === 'string') {
            workspaceId = createdOrg.body.id;
          }
        }

        // Mint durable CLI API key for the local Host Agent
        const keyRes = await pinnedLocalHttpsJson({
          port: input.port,
          caCertPem: input.caCertPem,
          pathname: '/api/cli/api-key/create',
          method: 'POST',
          headers: sessionHeaders,
          body: {
            source: 'auto',
            note: `LodyNest Host Agent (${input.machineName})`,
            ...(workspaceId ? { workspaceId } : {}),
          },
        });
        if (keyRes.status < 200 || keyRes.status >= 300 || typeof keyRes.body.token !== 'string') {
          throw new Error(
            `Failed to mint Host Agent CLI token (HTTP ${keyRes.status}): ${JSON.stringify(keyRes.body).slice(0, 300)}`
          );
        }

        const userObj = (authRes.body.user as { id?: string; email?: string } | undefined) ?? {};
        authRecord = {
          token: keyRes.body.token,
          keyId: typeof keyRes.body.keyId === 'string' ? keyRes.body.keyId : `key_${Date.now()}`,
          ...(userObj.id ? { userId: userObj.id } : {}),
          email: userObj.email ?? input.adminEmail,
          ...(workspaceId ? { workspaceId } : {}),
          createdAt: new Date().toISOString(),
        };
        fs.writeFileSync(authFilePath, `${JSON.stringify(authRecord, null, 2)}\n`, {
          encoding: 'utf8',
          mode: 0o600,
        });
      }

      const localLoopbackOrigin = `https://127.0.0.1:${input.port}`;
      const cliExec = input.cloudCliExecPath ?? process.execPath;
      const agentSpec: ManagedProcessSpec = {
        name: 'local-agent-host',
        command: cliExec,
        args: [
          input.cloudCliEntry,
          'start',
          '--auth',
          authRecord.token,
          '--machine-name',
          input.machineName,
        ],
        env: {
          ...input.cloudCliExtraEnv,
          LODY_PLATFORM: 'cloud',
          LODY_DATA_DIR: hostAgentDataDir,
          LODY_AUTH_URL: localLoopbackOrigin,
          LODY_AUTH_SITE_URL: localLoopbackOrigin,
          LODY_SERVER_URL: localLoopbackOrigin,
          SITE_URL: localLoopbackOrigin,
          NODE_EXTRA_CA_CERTS: input.paths.caCertPath,
          BROWSER: 'none',
          LODY_NO_BROWSER: '1',
          LODY_HEADLESS: '1',
        },
        autoRestart: true,
        maxRestarts: 5,
      };

      if (!this.supervisor) {
        throw new Error('Supervisor not initialized');
      }
      this.supervisor.register(agentSpec);
      // Start only the newly registered agent process
      this.supervisor.startAll();
      this.agentState = 'running';
      this.log(
        'info',
        `[lodynest] Local Cloud Agent Host started (machine=${input.machineName}, dataDir=${hostAgentDataDir})`
      );
    } catch (err) {
      this.agentState = 'failed';
      this.agentLastError = err instanceof Error ? err.message : String(err);
      this.log('warn', `[lodynest] Local Cloud Agent Host bootstrap failed: ${this.agentLastError}`);
    }
  }

  async createServerInvite(options?: { maxUses?: number; ttlHours?: number }): Promise<InviteRecord> {
    const record = createInvite({
      dataDir: this.activeDataDir,
      maxUses: options?.maxUses ?? 5,
      ttlHours: options?.ttlHours ?? 24,
    });

    // Live-sync invite list into running Convex backend without requiring server restart
    if (
      this.status === 'running' &&
      this.convexAdminKey &&
      this.activeConvexRpcPort !== null
    ) {
      const state = loadServerState(this.activeDataDir);
      await syncConvexEnvironmentVariables({
        convexRpcPort: this.activeConvexRpcPort,
        adminKey: this.convexAdminKey,
        env: buildConvexBackendEnv({
          config: state.config,
          secrets: state.secrets,
          bootstrapInviteCode: state.secrets.invites[0]?.code,
          trustedOrigins: this.activeTrustedOrigins,
        }),
      });
    }

    this.emitChange();
    return record;
  }

  async refreshNetwork(): Promise<HostControllerSnapshot> {
    const paths = getServerPaths(this.activeDataDir);
    if (!fs.existsSync(paths.configPath)) {
      return this.getSnapshot();
    }

    const reconciled = reconcileLeafCertAndNetwork({
      dataDir: this.activeDataDir,
      portOverride: this.gateway?.port,
    });
    this.activeTrustedOrigins = reconciled.trustedOrigins;
    this.activeEndpoints = reconciled.endpoints;

    if (this.gateway && reconciled.renewedCert) {
      this.gateway.updateTlsContext({
        leafKeyPem: reconciled.leafKeyPem,
        fullchainPem: reconciled.fullchainPem,
      });
    }

    if (
      this.status === 'running' &&
      this.convexAdminKey &&
      this.activeConvexRpcPort !== null
    ) {
      await syncConvexEnvironmentVariables({
        convexRpcPort: this.activeConvexRpcPort,
        adminKey: this.convexAdminKey,
        env: buildConvexBackendEnv({
          config: reconciled.config,
          secrets: reconciled.secrets,
          bootstrapInviteCode: reconciled.secrets.invites[0]?.code,
          trustedOrigins: this.activeTrustedOrigins,
        }),
      });
    }

    this.emitChange();
    return this.getSnapshot();
  }

  private async cleanupResources(): Promise<void> {
    // Stop supervised child processes (local Cloud Agent CLI + Convex) BEFORE tearing down
    // the gateway so agent clients disconnect cleanly without hanging `server.close()`.
    if (this.supervisor) {
      try {
        await this.supervisor.stopAll(5_000);
      } catch {
        // Ignore supervisor shutdown errors
      }
      this.supervisor = null;
    }
    if (this.gateway) {
      try {
        await this.gateway.close();
      } catch {
        // Ignore close errors
      }
      this.gateway = null;
    }
    if (this.streamsEngine) {
      try {
        this.streamsEngine.close();
      } catch {
        // Ignore SQLite close errors
      }
      this.streamsEngine = null;
    }
    this.convexAdminKey = null;
    this.activeConvexRpcPort = null;
    this.activeConvexHttpPort = null;
    this.agentState = 'stopped';
  }

  async stop(): Promise<void> {
    if (this.status === 'stopped' && !this.gateway && !this.supervisor && !this.streamsEngine) {
      return;
    }
    if (this.stopPromise) {
      return this.stopPromise;
    }
    this.stopPromise = (async () => {
      this.status = 'stopping';
      this.phase = 'stopping';
      this.statusMessage = 'Stopping LodyNest server…';
      this.emitChange();

      await this.cleanupResources();

      this.status = 'stopped';
      this.phase = 'stopped';
      this.statusMessage = 'Server is stopped';
      this.error = null;
      this.downloadProgress = null;
      this.emitChange();
    })().finally(() => {
      this.stopPromise = null;
    });

    return this.stopPromise;
  }
}

export function resolveConvexDownloadHint(): string | null {
  const target = resolveConvexBackendTarget();
  return target ? target.downloadUrl : null;
}
