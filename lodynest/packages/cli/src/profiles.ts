import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decodeBootstrapUri, verifyAndExtractPinnedCa } from '../../pki/src/index.ts';

export type ClientMode = 'local' | 'cloud';

export const LOCAL_HOST_PROFILE_ID = 'this-device';

export interface CloudProfile {
  id: string;
  name: string;
  publicOrigin: string;
  tailscaleOrigin?: string;
  preferTailscale: boolean;
  caFingerprintHex: string;
  caFingerprintHuman: string;
  caCertPath: string;
  dataDir: string;
  connectedAt: string;
  /** True when this profile points to the local machine's built-in LodyNest server. */
  isLocalHost?: boolean;
}

export interface ProfilesStore {
  version: 1;
  /** Explicit operating mode: `'local'` (serverless) or `'cloud'` (connected LodyNest hub). */
  mode: ClientMode;
  activeProfileId: string | null;
  profiles: CloudProfile[];
}

export interface LocalModePaths {
  rootDir: string;
  dataDir: string;
  electronUserDataDir: string;
}

export function resolveLodyNestHome(explicitHome?: string): string {
  const configured = explicitHome?.trim() || process.env.LODYNEST_HOME?.trim();
  if (configured) return path.resolve(configured);
  return path.join(os.homedir(), '.lodynest');
}

export function resolveLocalModePaths(explicitHome?: string): LocalModePaths {
  const rootDir = path.join(resolveLodyNestHome(explicitHome), 'local');
  return {
    rootDir,
    dataDir: path.join(rootDir, 'lody-data'),
    electronUserDataDir: path.join(rootDir, 'electron-user-data'),
  };
}

/**
 * Detects headless / no-display environments (SSH sessions, Linux servers/containers without
 * X11/Wayland, CI runners, or explicit `--headless` / `LODY_HEADLESS=1`).
 */
export function detectHeadlessEnvironment(options?: {
  explicitHeadless?: boolean;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
}): boolean {
  if (options?.explicitHeadless === true) return true;
  if (options?.explicitHeadless === false) return false;
  const env = options?.env ?? process.env;
  const platform = options?.platform ?? process.platform;
  if (env.LODY_HEADLESS === '1' || env.LODY_NO_BROWSER === '1' || env.BROWSER === 'none') {
    return true;
  }
  if (env.CI === 'true' || env.CI === '1') {
    return true;
  }
  if (env.SSH_CONNECTION || env.SSH_TTY || env.SSH_CLIENT) {
    return true;
  }
  if (platform === 'linux' && !env.DISPLAY && !env.WAYLAND_DISPLAY) {
    return true;
  }
  return false;
}

function getProfilesIndexPath(homeDir: string): string {
  return path.join(homeDir, 'profiles.json');
}

function sanitizeProfileId(rawName: string): string {
  const slug = rawName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug || `server-${crypto.randomBytes(4).toString('hex')}`;
}

export function readProfilesStore(homeDir?: string): ProfilesStore {
  const home = resolveLodyNestHome(homeDir);
  const filePath = getProfilesIndexPath(home);
  if (!fs.existsSync(filePath)) {
    return { version: 1, mode: 'local', activeProfileId: null, profiles: [] };
  }
  const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<ProfilesStore>;
  const profiles = Array.isArray(parsed.profiles) ? parsed.profiles : [];
  const activeProfileId = parsed.activeProfileId ?? null;
  const hasActiveCloud =
    activeProfileId !== null && profiles.some((p) => p.id === activeProfileId);
  const mode: ClientMode =
    parsed.mode === 'local' || parsed.mode === 'cloud'
      ? parsed.mode === 'cloud' && !hasActiveCloud
        ? 'local'
        : parsed.mode
      : hasActiveCloud
        ? 'cloud'
        : 'local';

  return {
    version: 1,
    mode,
    activeProfileId,
    profiles,
  };
}

function writeProfilesStore(homeDir: string, store: ProfilesStore): void {
  fs.mkdirSync(homeDir, { recursive: true, mode: 0o700 });
  const filePath = getProfilesIndexPath(homeDir);
  fs.writeFileSync(filePath, `${JSON.stringify(store, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
}

/**
 * Switches between `'local'` (serverless / offline mode) and `'cloud'` (connected LodyNest server)
 * without deleting saved server profiles.
 */
export function setClientMode(
  mode: ClientMode,
  options?: { profileId?: string; homeDir?: string }
): ProfilesStore {
  const home = resolveLodyNestHome(options?.homeDir);
  const store = readProfilesStore(home);
  if (mode === 'local') {
    store.mode = 'local';
    writeProfilesStore(home, store);
    return store;
  }

  const target = options?.profileId
    ? store.profiles.find((p) => p.id === options.profileId || p.name === options.profileId)
    : store.profiles.find((p) => p.id === store.activeProfileId) ?? store.profiles[0];

  if (!target) {
    throw new Error('No saved LodyNest server profile. Connect first via "lodynest cloud connect <uri>".');
  }
  store.mode = 'cloud';
  store.activeProfileId = target.id;
  writeProfilesStore(home, store);
  return store;
}

/**
 * Connects this device to a LodyNest server using its out-of-band Bootstrap URI.
 * Performs live TLS handshake + constant-time Root CA SPKI fingerprint pinning,
 * persists `ca.pem` (`0600`) and creates an isolated `LODY_DATA_DIR` per server.
 */
export async function connectProfileFromBootstrapUri(options: {
  bootstrapUri: string;
  name?: string;
  homeDir?: string;
  preferTailscale?: boolean;
  timeoutMs?: number;
}): Promise<CloudProfile> {
  const home = resolveLodyNestHome(options.homeDir);
  const info = decodeBootstrapUri(options.bootstrapUri);

  // Zero-MITM verification over live TLS handshake
  const verified = await verifyAndExtractPinnedCa({
    url: info.url,
    expectedCaFingerprint: info.caFingerprint,
    timeoutMs: options.timeoutMs,
  });

  const store = readProfilesStore(home);
  const rawName = options.name?.trim() || info.name || new URL(info.url).hostname;
  const id = sanitizeProfileId(rawName);
  const profileDir = path.join(home, 'profiles', id);
  const dataDir = path.join(profileDir, 'lody-data');
  const caCertPath = path.join(profileDir, 'ca.pem');

  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(caCertPath, verified.caCertPem, { encoding: 'utf8', mode: 0o600 });

  const profile: CloudProfile = {
    id,
    name: rawName,
    publicOrigin: info.url,
    ...(info.tailscaleUrl ? { tailscaleOrigin: info.tailscaleUrl } : {}),
    preferTailscale: options.preferTailscale ?? false,
    caFingerprintHex: verified.caFingerprint.hex,
    caFingerprintHuman: verified.caFingerprint.humanCode,
    caCertPath,
    dataDir,
    connectedAt: new Date().toISOString(),
  };

  const existingIdx = store.profiles.findIndex((p) => p.id === id);
  if (existingIdx >= 0) {
    store.profiles[existingIdx] = profile;
  } else {
    store.profiles.push(profile);
  }
  store.mode = 'cloud';
  store.activeProfileId = id;
  writeProfilesStore(home, store);
  return profile;
}

/**
 * Registers or updates the dedicated `'this-device'` profile pointing to this machine's
 * own built-in LodyNest Server over loopback (`https://127.0.0.1:<port>`) with the local
 * server's pinned Root CA (`0600`), so Desktop / CLI can connect locally without being
 * disrupted by LAN IP or Wi-Fi changes.
 */
export function upsertLocalHostProfile(options: {
  port: number;
  serverName: string;
  caCertPath: string;
  caFingerprintHex: string;
  caFingerprintHuman: string;
  tailscaleOrigin?: string;
  activate?: boolean;
  homeDir?: string;
}): CloudProfile {
  const home = resolveLodyNestHome(options.homeDir);
  const store = readProfilesStore(home);
  const id = LOCAL_HOST_PROFILE_ID;
  const profileDir = path.join(home, 'profiles', id);
  const dataDir = path.join(profileDir, 'lody-data');
  const caCertDst = path.join(profileDir, 'ca.pem');

  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const caPem = fs.readFileSync(options.caCertPath, 'utf8');
  fs.writeFileSync(caCertDst, caPem, { encoding: 'utf8', mode: 0o600 });

  const localOrigin = `https://127.0.0.1:${options.port}`;
  const profile: CloudProfile = {
    id,
    name: `${options.serverName} (This Device)`,
    publicOrigin: localOrigin,
    ...(options.tailscaleOrigin ? { tailscaleOrigin: options.tailscaleOrigin } : {}),
    preferTailscale: false,
    caFingerprintHex: options.caFingerprintHex,
    caFingerprintHuman: options.caFingerprintHuman,
    caCertPath: caCertDst,
    dataDir,
    connectedAt: new Date().toISOString(),
    isLocalHost: true,
  };

  const existingIdx = store.profiles.findIndex((p) => p.id === id);
  if (existingIdx >= 0) {
    store.profiles[existingIdx] = profile;
  } else {
    store.profiles.unshift(profile);
  }
  if (options.activate !== false) {
    store.mode = 'cloud';
    store.activeProfileId = id;
  }
  writeProfilesStore(home, store);
  return profile;
}

/**
 * Returns the active cloud profile ONLY when `store.mode === 'cloud'`.
 * Returns `null` when operating in serverless `'local'` mode or when no server is configured.
 */
export function getActiveProfile(homeDir?: string): CloudProfile | null {
  const store = readProfilesStore(homeDir);
  if (store.mode === 'local' || !store.activeProfileId) return null;
  return store.profiles.find((p) => p.id === store.activeProfileId) ?? null;
}

export function selectActiveProfile(idOrName: string, homeDir?: string): CloudProfile {
  const home = resolveLodyNestHome(homeDir);
  const store = readProfilesStore(home);
  const found = store.profiles.find((p) => p.id === idOrName || p.name === idOrName);
  if (!found) {
    throw new Error(`Profile "${idOrName}" not found.`);
  }
  store.mode = 'cloud';
  store.activeProfileId = found.id;
  writeProfilesStore(home, store);
  return found;
}

export function removeProfile(idOrName: string, homeDir?: string): boolean {
  const home = resolveLodyNestHome(homeDir);
  const store = readProfilesStore(home);
  const idx = store.profiles.findIndex((p) => p.id === idOrName || p.name === idOrName);
  if (idx === -1) return false;
  const [removed] = store.profiles.splice(idx, 1);
  if (store.activeProfileId === removed!.id) {
    store.activeProfileId = store.profiles[0]?.id ?? null;
    if (!store.activeProfileId) {
      store.mode = 'local';
    }
  }
  writeProfilesStore(home, store);
  return true;
}

function applyHeadlessEnv(env: NodeJS.ProcessEnv, headless: boolean): void {
  if (!headless) return;
  env.BROWSER = 'none';
  env.LODY_NO_BROWSER = '1';
  env.LODY_HEADLESS = '1';
}

/**
 * Builds the runtime environment for **serverless / local-only** Lody operation
 * (no LodyNest hub required; isolates `~/.lodynest/local/lody-data` from cloud profiles).
 */
export function buildLocalModeCliEnv(options?: {
  homeDir?: string;
  baseEnv?: NodeJS.ProcessEnv;
  headless?: boolean;
}): NodeJS.ProcessEnv {
  const localPaths = resolveLocalModePaths(options?.homeDir);
  fs.mkdirSync(localPaths.dataDir, { recursive: true, mode: 0o700 });
  const env: NodeJS.ProcessEnv = {
    ...(options?.baseEnv ?? process.env),
    LODY_PLATFORM: 'local',
    LODY_DATA_DIR: localPaths.dataDir,
  };
  // Strip any cloud / custom-CA pointers so serverless mode never attempts remote connections
  delete env.LODY_AUTH_URL;
  delete env.LODY_AUTH_SITE_URL;
  delete env.LODY_SERVER_URL;
  delete env.SITE_URL;
  delete env.NODE_EXTRA_CA_CERTS;
  delete env.LODY_MCP_HTTP_DISABLED;

  const isHeadless = detectHeadlessEnvironment({
    explicitHeadless: options?.headless,
    env: options?.baseEnv ?? process.env,
  });
  applyHeadlessEnv(env, isHeadless);
  return env;
}

/**
 * Builds the exact runtime environment passed to upstream Lody Cloud CLI.
 * Guarantees isolated `LODY_DATA_DIR`, single-origin HTTPS endpoints, pinned
 * `NODE_EXTRA_CA_CERTS`, HTTP MCP host preservation, and automatic headless safety.
 */
export function buildUpstreamCliEnv(
  profile: CloudProfile,
  baseEnv: NodeJS.ProcessEnv = process.env,
  options?: { headless?: boolean }
): NodeJS.ProcessEnv {
  const origin =
    profile.preferTailscale && profile.tailscaleOrigin
      ? profile.tailscaleOrigin
      : profile.publicOrigin;

  const env: NodeJS.ProcessEnv = {
    ...baseEnv,
    LODY_PLATFORM: 'cloud',
    LODY_DATA_DIR: profile.dataDir,
    LODY_AUTH_URL: origin,
    LODY_AUTH_SITE_URL: origin,
    LODY_SERVER_URL: origin,
    SITE_URL: origin,
    NODE_EXTRA_CA_CERTS: profile.caCertPath,
  };
  // Keep default HTTP MCP host enabled so MCP subprocesses inherit NODE_EXTRA_CA_CERTS.
  delete env.LODY_MCP_HTTP_DISABLED;

  const isHeadless = detectHeadlessEnvironment({
    explicitHeadless: options?.headless,
    env: baseEnv,
  });
  applyHeadlessEnv(env, isHeadless);
  return env;
}
