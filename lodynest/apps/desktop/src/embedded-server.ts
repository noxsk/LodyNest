import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  loadServerState,
  LodyNestHostController,
  resolveConvexDeployBundlePath,
  resolveServerDataDir,
  type HostControllerSnapshot,
} from '../../../packages/server/src/index.ts';
import { TailscalePreviewProxy } from '../../../packages/tailscale-bridge/src/index.ts';
import {
  LOCAL_HOST_PROFILE_ID,
  readProfilesStore,
  upsertLocalHostProfile,
} from '../../../packages/cli/src/profiles.ts';
import { ensureLoopbackNoProxy } from '../../../packages/cli/src/runtime-relay.ts';

export interface DesktopHostPreferences {
  version: 1;
  /** Whether Desktop automatically hosts the built-in LodyNest server while Desktop is open. */
  enabled: boolean;
  port: number;
  name?: string;
  publicHost?: string;
  withLocalAgent: boolean;
}

export interface DesktopHostStateSnapshot extends HostControllerSnapshot {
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

export function resolveDesktopHostPrefsPath(dataDir?: string): string {
  return path.join(resolveServerDataDir(dataDir), 'desktop-host.json');
}

export function readDesktopHostPreferences(dataDir?: string): DesktopHostPreferences {
  const filePath = resolveDesktopHostPrefsPath(dataDir);
  const defaults: DesktopHostPreferences = {
    version: 1,
    enabled: false,
    port: 8443,
    withLocalAgent: true,
  };
  if (!fs.existsSync(filePath)) {
    return defaults;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<DesktopHostPreferences>;
    const port =
      typeof parsed.port === 'number' && Number.isInteger(parsed.port) && parsed.port >= 1 && parsed.port <= 65535
        ? parsed.port
        : 8443;
    return {
      version: 1,
      enabled: parsed.enabled === true,
      port,
      ...(typeof parsed.name === 'string' && parsed.name.trim() ? { name: parsed.name.trim() } : {}),
      ...(typeof parsed.publicHost === 'string' && parsed.publicHost.trim()
        ? { publicHost: parsed.publicHost.trim() }
        : {}),
      withLocalAgent: parsed.withLocalAgent !== false,
    };
  } catch {
    return defaults;
  }
}

export function writeDesktopHostPreferences(
  prefs: DesktopHostPreferences,
  dataDir?: string
): DesktopHostPreferences {
  const filePath = resolveDesktopHostPrefsPath(dataDir);
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  fs.writeFileSync(filePath, `${JSON.stringify(prefs, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
  return prefs;
}

export function resolveBundledCloudCliEntry(searchDirs: readonly string[]): string | null {
  const envOverride = process.env.LODYNEST_UPSTREAM_CLI_ENTRY?.trim();
  const resourcesPath =
    typeof process.resourcesPath === 'string' && process.resourcesPath.length > 0
      ? process.resourcesPath
      : undefined;

  const candidates = [
    envOverride,
    resourcesPath ? path.join(resourcesPath, 'app.asar.unpacked/resources/cli/cloud/index.js') : undefined,
    resourcesPath ? path.join(resourcesPath, 'cli/cloud/index.js') : undefined,
    ...searchDirs.flatMap((dir) => [
      path.resolve(dir, '../../resources/cli/cloud/index.js'),
      path.resolve(dir, '../../../packages/cli/vendor-cli/index.js'),
      path.resolve(dir, '../../../../packages/cli/vendor-cli/index.js'),
    ]),
  ].filter((c): c is string => Boolean(c));

  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return null;
}

/**
 * Resolves the macOS Helper executable when packaged so spawning an embedded
 * `ELECTRON_RUN_AS_NODE=1` CLI child never bounces a duplicate Dock icon.
 */
export function resolveEmbeddedNodeExecPath(): string {
  if (process.platform === 'darwin') {
    const execPath = process.execPath;
    const macOsMarker = `${path.sep}Contents${path.sep}MacOS${path.sep}`;
    const idx = execPath.indexOf(macOsMarker);
    if (idx !== -1) {
      const appContentsDir = execPath.slice(0, idx + `${path.sep}Contents`.length);
      const productName = path.basename(execPath);
      const helperName = `${productName} Helper`;
      const helperPath = path.join(
        appContentsDir,
        'Frameworks',
        `${helperName}.app`,
        'Contents',
        'MacOS',
        helperName
      );
      if (fs.existsSync(helperPath)) {
        return helperPath;
      }
    }
  }
  return process.execPath;
}

export interface DesktopEmbeddedHostManagerOptions {
  dataDir?: string;
  searchDirs: readonly string[];
  resolveWebDistDir: () => string | undefined;
  ensureRuntimeRelayOrigin?: () => Promise<string | null>;
  downloadFetchImpl?: typeof fetch;
  onStateChange?: (snapshot: DesktopHostStateSnapshot) => void;
  onLog?: (level: 'info' | 'warn' | 'error', message: string) => void;
}

/**
 * Electron Main-process controller for Desktop Built-in Server Mode (Option B:
 * lives and dies strictly with the Electron Desktop process).
 */
export class DesktopEmbeddedHostManager {
  private readonly dataDir: string;
  private readonly searchDirs: readonly string[];
  private readonly resolveWebDistDir: () => string | undefined;
  private readonly ensureRuntimeRelayOrigin?: () => Promise<string | null>;
  private readonly downloadFetchImpl?: typeof fetch;
  private readonly onStateChange?: (snapshot: DesktopHostStateSnapshot) => void;
  private readonly controller: LodyNestHostController;
  private previewProxy: TailscalePreviewProxy | null = null;

  constructor(options: DesktopEmbeddedHostManagerOptions) {
    this.dataDir = resolveServerDataDir(options.dataDir);
    this.searchDirs = options.searchDirs;
    this.resolveWebDistDir = options.resolveWebDistDir;
    this.ensureRuntimeRelayOrigin = options.ensureRuntimeRelayOrigin;
    this.downloadFetchImpl = options.downloadFetchImpl;
    this.onStateChange = options.onStateChange;

    this.controller = new LodyNestHostController({
      dataDir: this.dataDir,
      onLog: options.onLog,
      onStateChange: () => {
        this.emit();
      },
    });
  }

  private emit(): void {
    try {
      this.onStateChange?.(this.getSnapshot());
    } catch {
      // Ignore UI listener errors
    }
  }

  private getPreviewProxy(): TailscalePreviewProxy {
    if (!this.previewProxy) {
      const state = loadServerState(this.dataDir);
      this.previewProxy = new TailscalePreviewProxy({
        jwtPublicKeyPem: state.secrets.streamsJwtPublicKeyPem,
      });
    }
    return this.previewProxy;
  }

  getPreferences(): DesktopHostPreferences {
    return readDesktopHostPreferences(this.dataDir);
  }

  getSnapshot(): DesktopHostStateSnapshot {
    const base = this.controller.getSnapshot();
    const preferences = this.getPreferences();
    const cloudCliEntry = resolveBundledCloudCliEntry(this.searchDirs);
    const convexBundlePath = resolveConvexDeployBundlePath({ searchDirs: this.searchDirs });
    return {
      ...base,
      preferences,
      cloudCliAvailable: Boolean(cloudCliEntry),
      convexBundleAvailable: Boolean(convexBundlePath),
    };
  }

  async start(input?: DesktopStartHostInput): Promise<DesktopHostStateSnapshot> {
    const currentPrefs = this.getPreferences();
    const nextPrefs: DesktopHostPreferences = {
      version: 1,
      enabled: true,
      port: input?.port ?? currentPrefs.port ?? 8443,
      ...(input?.name !== undefined
        ? input.name.trim()
          ? { name: input.name.trim() }
          : {}
        : currentPrefs.name
          ? { name: currentPrefs.name }
          : {}),
      ...(input?.publicHost !== undefined
        ? input.publicHost.trim()
          ? { publicHost: input.publicHost.trim() }
          : {}
        : currentPrefs.publicHost
          ? { publicHost: currentPrefs.publicHost }
          : {}),
      withLocalAgent: input?.withLocalAgent ?? currentPrefs.withLocalAgent ?? true,
    };
    writeDesktopHostPreferences(nextPrefs, this.dataDir);

    const cloudCliEntry = resolveBundledCloudCliEntry(this.searchDirs);
    const convexBundlePath = resolveConvexDeployBundlePath({ searchDirs: this.searchDirs });
    const webDistDir = this.resolveWebDistDir();

    const cloudCliExtraEnv: Record<string, string | undefined> = {
      ELECTRON_RUN_AS_NODE: '1',
    };
    if (nextPrefs.withLocalAgent && this.ensureRuntimeRelayOrigin) {
      const relayOrigin = await this.ensureRuntimeRelayOrigin().catch(() => null);
      if (relayOrigin) {
        cloudCliExtraEnv.LODY_RUNTIME_BASE_URL = relayOrigin;
        ensureLoopbackNoProxy(cloudCliExtraEnv);
      }
    }

    const snap = await this.controller.start({
      dataDir: this.dataDir,
      port: nextPrefs.port,
      name: nextPrefs.name,
      publicIp: nextPrefs.publicHost,
      webDistDir,
      convexBundlePath: convexBundlePath ?? undefined,
      autoDownloadConvex: true,
      downloadFetchImpl: this.downloadFetchImpl,
      withLocalAgent: nextPrefs.withLocalAgent,
      cloudCliEntry: cloudCliEntry ?? undefined,
      cloudCliExecPath: resolveEmbeddedNodeExecPath(),
      cloudCliExtraEnv,
      machineName: os.hostname() || 'LodyNest Desktop',
      previewProxyHandler: (req, res) => this.getPreviewProxy().handleHttp(req, res),
      previewProxyUpgrade: (req, socket, head) =>
        this.getPreviewProxy().handleUpgrade(req, socket, head),
    });

    // Keep the saved `this-device` client profile synchronized with any updated port/CA
    const store = readProfilesStore();
    if (
      store.profiles.some((p) => p.id === LOCAL_HOST_PROFILE_ID) &&
      snap.caCertPath &&
      snap.caFingerprintHex &&
      snap.caFingerprintHuman
    ) {
      upsertLocalHostProfile({
        port: snap.port,
        serverName: snap.serverName,
        caCertPath: snap.caCertPath,
        caFingerprintHex: snap.caFingerprintHex,
        caFingerprintHuman: snap.caFingerprintHuman,
        tailscaleOrigin: snap.endpoints.find((e) => e.kind === 'tailscale')?.origin,
        activate: false,
      });
    }

    return this.getSnapshot();
  }

  async stop(options?: { persistDisabled?: boolean }): Promise<DesktopHostStateSnapshot> {
    if (options?.persistDisabled !== false) {
      const prefs = this.getPreferences();
      writeDesktopHostPreferences({ ...prefs, enabled: false }, this.dataDir);
    }
    await this.controller.stop();
    this.previewProxy = null;
    return this.getSnapshot();
  }

  async createInvite(options?: { maxUses?: number; ttlHours?: number }) {
    return this.controller.createServerInvite(options);
  }

  async refreshNetwork(): Promise<DesktopHostStateSnapshot> {
    await this.controller.refreshNetwork();
    return this.getSnapshot();
  }

  /**
   * Ensures the built-in server is running and upserts the `'this-device'` Cloud profile
   * pinned to this machine's own Root CA over `https://127.0.0.1:<port>`.
   */
  async prepareSelfConnectProfile(): Promise<{ profileId: string; origin: string }> {
    let snap = this.getSnapshot();
    if (snap.status !== 'running') {
      snap = await this.start();
    }
    if (!snap.caCertPath || !snap.caFingerprintHex || !snap.caFingerprintHuman) {
      throw new Error('Local server PKI is not initialized');
    }
    const profile = upsertLocalHostProfile({
      port: snap.port,
      serverName: snap.serverName,
      caCertPath: snap.caCertPath,
      caFingerprintHex: snap.caFingerprintHex,
      caFingerprintHuman: snap.caFingerprintHuman,
      tailscaleOrigin: snap.endpoints.find((e) => e.kind === 'tailscale')?.origin,
      activate: true,
    });
    return { profileId: profile.id, origin: profile.publicOrigin };
  }
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function renderLocalHostBootingHtml(input: {
  title: string;
  subtitle: string;
}): string {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeHtml(input.title)}</title>
<style>
  :root { color-scheme: light dark; }
  body {
    margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 32px;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    background: Canvas; color: CanvasText;
  }
  .box { text-align: center; max-width: 420px; }
  .spinner {
    width: 28px; height: 28px; margin: 0 auto 18px; border-radius: 50%;
    border: 2.5px solid color-mix(in oklab, CanvasText 18%, transparent);
    border-top-color: CanvasText; animation: spin 0.8s linear infinite;
  }
  @keyframes spin { to { transform: rotate(360deg); } }
  h1 { margin: 0 0 8px; font-size: 18px; font-weight: 600; }
  p { margin: 0; font-size: 13px; opacity: 0.72; line-height: 1.5; }
</style>
</head>
<body>
  <div class="box">
    <div class="spinner"></div>
    <h1>${escapeHtml(input.title)}</h1>
    <p id="status-msg">${escapeHtml(input.subtitle)}</p>
  </div>
</body>
</html>`;
}
