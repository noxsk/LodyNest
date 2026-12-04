import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildLocalModeCliEnv,
  buildUpstreamCliEnv,
  readProfilesStore,
  resolveLocalModePaths,
  type ClientMode,
  type CloudProfile,
} from '../../../packages/cli/src/profiles.ts';
import { computeCertSpkiFingerprint, fingerprintsEqual } from '../../../packages/pki/src/index.ts';

/**
 * Chromium `net::Error` verification codes used by Electron's `session.setCertificateVerifyProc`:
 * - `0`  : Certificate accepted (verified against LodyNest pinned Private Root CA)
 * - `-2` : Certificate rejected (`ERR_FAILED` — MITM / invalid signature / SAN mismatch on pinned host)
 * - `-3` : Fall back to Chromium's default OS certificate verification (for all non-LodyNest origins)
 */
export type ElectronCertVerifyDecision = 0 | -2 | -3;

export interface DesktopLocalLaunchContext {
  mode: 'local';
  profile: null;
  targetOrigin: string | null;
  targetHostname: null;
  electronUserDataDir: string;
  caCertPem: null;
  runtimeEnv: Record<string, string>;
}

export interface DesktopCloudLaunchContext {
  mode: 'cloud';
  profile: CloudProfile;
  targetOrigin: string;
  targetHostname: string;
  electronUserDataDir: string;
  caCertPem: string;
  runtimeEnv: Record<string, string>;
}

export type DesktopLaunchContext = DesktopLocalLaunchContext | DesktopCloudLaunchContext;

/**
 * Backward-compatible alias returning the active Cloud context (or `null` in Local mode).
 */
export function resolveDesktopProfileContext(options?: {
  profileId?: string;
  homeDir?: string;
}): DesktopCloudLaunchContext | null {
  const ctx = resolveDesktopLaunchContext(options);
  return ctx.mode === 'cloud' ? ctx : null;
}

/**
 * Resolves the Desktop launch context across BOTH operating modes:
 * - `'local'` (serverless / offline default when no server is connected or Local mode is selected)
 * - `'cloud'` (connected LodyNest server with isolated `userData` and pinned Root CA)
 *
 * Guarantees the desktop app NEVER traps users behind a jarring pre-launch server wall.
 */
export function resolveDesktopLaunchContext(options?: {
  profileId?: string;
  forceLocal?: boolean;
  homeDir?: string;
  localRendererUrl?: string;
}): DesktopLaunchContext {
  const store = readProfilesStore(options?.homeDir);
  const localPaths = resolveLocalModePaths(options?.homeDir);

  let selectedProfile: CloudProfile | null = null;
  if (!options?.forceLocal) {
    if (options?.profileId) {
      selectedProfile = store.profiles.find((p) => p.id === options.profileId) ?? null;
    } else if (store.mode === 'cloud' && store.activeProfileId) {
      selectedProfile = store.profiles.find((p) => p.id === store.activeProfileId) ?? null;
    }
  }

  if (!selectedProfile) {
    const cliEnv = buildLocalModeCliEnv({
      homeDir: options?.homeDir,
      baseEnv: {},
      headless: false,
    });
    const runtimeEnv: Record<string, string> = {};
    for (const [k, v] of Object.entries(cliEnv)) {
      if (v !== undefined) runtimeEnv[k] = v;
    }
    runtimeEnv.VITE_LODY_PLATFORM = 'local';

    return {
      mode: 'local',
      profile: null,
      targetOrigin: options?.localRendererUrl ?? null,
      targetHostname: null,
      electronUserDataDir: localPaths.electronUserDataDir,
      caCertPem: null,
      runtimeEnv,
    };
  }

  const targetOrigin =
    selectedProfile.preferTailscale && selectedProfile.tailscaleOrigin
      ? selectedProfile.tailscaleOrigin
      : selectedProfile.publicOrigin;
  const parsedUrl = new URL(targetOrigin);
  const electronUserDataDir = path.join(path.dirname(selectedProfile.dataDir), 'electron-user-data');
  const caCertPem = fs.readFileSync(selectedProfile.caCertPath, 'utf8');

  const cliEnv = buildUpstreamCliEnv(selectedProfile, {}, { headless: false });
  const runtimeEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(cliEnv)) {
    if (v !== undefined) runtimeEnv[k] = v;
  }
  runtimeEnv.VITE_LODY_PLATFORM = 'cloud';
  runtimeEnv.VITE_CONVEX_URL = targetOrigin;
  runtimeEnv.VITE_AUTH_SITE_URL = targetOrigin;
  runtimeEnv.VITE_SITE_URL = targetOrigin;
  runtimeEnv.VITE_CLOUD_HTTP_URL = targetOrigin;
  runtimeEnv.VITE_LORO_STREAMS_BASE_URL = targetOrigin;

  return {
    mode: 'cloud',
    profile: selectedProfile,
    targetOrigin,
    targetHostname: parsedUrl.hostname.replace(/^\[|\]$/g, ''),
    electronUserDataDir,
    caCertPem,
    runtimeEnv,
  };
}

export function getDesktopConnectionStateSnapshot(homeDir?: string): {
  mode: ClientMode;
  activeProfileId: string | null;
  activeOrigin: string | null;
  profiles: Array<{
    id: string;
    name: string;
    publicOrigin: string;
    tailscaleOrigin?: string;
    caFingerprintHuman: string;
    preferTailscale: boolean;
  }>;
} {
  const store = readProfilesStore(homeDir);
  const active =
    store.mode === 'cloud' && store.activeProfileId
      ? store.profiles.find((p) => p.id === store.activeProfileId) ?? null
      : null;

  return {
    mode: active ? 'cloud' : 'local',
    activeProfileId: active ? active.id : null,
    activeOrigin: active
      ? active.preferTailscale && active.tailscaleOrigin
        ? active.tailscaleOrigin
        : active.publicOrigin
      : null,
    profiles: store.profiles.map((p) => ({
      id: p.id,
      name: p.name,
      publicOrigin: p.publicOrigin,
      ...(p.tailscaleOrigin ? { tailscaleOrigin: p.tailscaleOrigin } : {}),
      caFingerprintHuman: p.caFingerprintHuman,
      preferTailscale: p.preferTailscale,
    })),
  };
}

/**
 * Pure cryptographic verifier powering Electron's `session.setCertificateVerifyProc`.
 */
export function verifyElectronCertWithPinnedCa(input: {
  hostname: string;
  leafCertPem: string;
  profile: CloudProfile;
  caCertPem: string;
  nowMs?: number;
}): ElectronCertVerifyDecision {
  const reqHost = input.hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  const allowedHosts = new Set<string>();
  allowedHosts.add(
    new URL(input.profile.publicOrigin).hostname.toLowerCase().replace(/^\[|\]$/g, '')
  );
  if (input.profile.tailscaleOrigin) {
    allowedHosts.add(
      new URL(input.profile.tailscaleOrigin).hostname.toLowerCase().replace(/^\[|\]$/g, '')
    );
  }

  // Non-LodyNest host -> delegate to Chromium OS root store
  if (!allowedHosts.has(reqHost)) {
    return -3;
  }

  try {
    const caFp = computeCertSpkiFingerprint(input.caCertPem);
    const expectedBytes = Buffer.from(input.profile.caFingerprintHex, 'hex');
    if (!fingerprintsEqual(caFp.bytes, expectedBytes)) {
      return -2;
    }

    const caX509 = new crypto.X509Certificate(input.caCertPem);
    const leafX509 = new crypto.X509Certificate(input.leafCertPem);

    const now = input.nowMs ?? Date.now();
    if (now < Date.parse(leafX509.validFrom) || now > Date.parse(leafX509.validTo)) {
      return -2;
    }
    if (now < Date.parse(caX509.validFrom) || now > Date.parse(caX509.validTo)) {
      return -2;
    }

    if (!leafX509.verify(caX509.publicKey)) {
      return -2;
    }

    const isIp = /^\d{1,3}(\.\d{1,3}){3}$/.test(reqHost) || reqHost.includes(':');
    const sanMatch = isIp
      ? Boolean(leafX509.checkIP(reqHost))
      : Boolean(leafX509.checkHost(reqHost));

    return sanMatch ? 0 : -2;
  } catch {
    return -2;
  }
}
