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
import { getCloudFailureCopy, type DesktopLocale } from './desktop-i18n.ts';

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

export function getDesktopConnectionStateSnapshot(
  homeDir?: string,
  options?: { localRuntimeAvailable?: boolean }
): {
  mode: ClientMode;
  activeProfileId: string | null;
  activeOrigin: string | null;
  localRuntimeAvailable: boolean;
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
    localRuntimeAvailable: options?.localRuntimeAvailable ?? false,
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
 * Resolves the bundled Local Mode Electron engine entrypoint (`local-engine.js`)
 * if packaged alongside the dual-mode main dispatcher.
 */
export function resolveLocalEngineEntry(searchDirs: readonly string[]): string | null {
  for (const dir of searchDirs) {
    for (const filename of ['local-engine.js', 'local-engine.cjs']) {
      const candidate = path.join(dir, filename);
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
  }
  return null;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/**
 * Renders a self-contained recovery document when a configured Cloud server
 * cannot be reached, so users can always retry, pick another server, or drop
 * straight into offline Local Mode with one click.
 */
export function renderCloudLoadFailureHtml(input: {
  serverName: string;
  targetOrigin: string;
  errorDescription: string;
  localRuntimeAvailable: boolean;
  locale?: DesktopLocale;
}): string {
  const copy = getCloudFailureCopy(input.locale ?? 'en');
  const htmlLang = (input.locale ?? 'en').replace('_', '-');
  const safeName = escapeHtml(input.serverName);
  const safeOrigin = escapeHtml(input.targetOrigin);
  const safeError = escapeHtml(input.errorDescription || 'Connection failed');
  const localButton = input.localRuntimeAvailable
    ? `<button id="btn-local" class="primary" type="button">${escapeHtml(copy.useLocalMode)}</button>`
    : '';
  return `<!doctype html>
<html lang="${escapeHtml(htmlLang)}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeHtml(copy.pageTitle)}</title>
<style>
  :root { color-scheme: light dark; }
  body {
    margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 32px;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    background: Canvas; color: CanvasText;
  }
  .card {
    width: 100%; max-width: 440px; padding: 28px; border-radius: 14px;
    border: 1px solid color-mix(in oklab, CanvasText 12%, transparent);
    background: color-mix(in oklab, CanvasText 3%, Canvas);
  }
  h1 { margin: 0 0 8px; font-size: 20px; font-weight: 600; letter-spacing: -0.02em; }
  p { margin: 0 0 14px; font-size: 14px; line-height: 1.5; opacity: 0.78; }
  code {
    display: block; padding: 10px 12px; border-radius: 8px; font-size: 12px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace; word-break: break-all;
    background: color-mix(in oklab, CanvasText 7%, transparent); margin-bottom: 18px;
  }
  .actions { display: flex; flex-direction: column; gap: 10px; }
  button {
    appearance: none; height: 38px; border-radius: 9px; font-size: 14px; font-weight: 500;
    cursor: pointer; border: 1px solid color-mix(in oklab, CanvasText 16%, transparent);
    background: transparent; color: CanvasText;
  }
  button.primary {
    border-color: transparent; background: CanvasText; color: Canvas;
  }
  button:hover { opacity: 0.88; }
</style>
</head>
<body>
  <main class="card">
    <h1>${escapeHtml(copy.headingPrefix)} ${safeName}</h1>
    <p>${escapeHtml(copy.bodyPrefix)} <strong>${safeOrigin}</strong>${escapeHtml(copy.bodySuffix)}</p>
    <code>${safeError}</code>
    <div class="actions">
      ${localButton}
      <button id="btn-retry" type="button">${escapeHtml(copy.retry)}</button>
      <button id="btn-connect" type="button">${escapeHtml(copy.connectAnother)}</button>
    </div>
  </main>
  <script>
    const origin = ${JSON.stringify(input.targetOrigin).replaceAll('<', '\\u003c')};
    document.getElementById('btn-retry')?.addEventListener('click', () => {
      window.location.href = origin;
    });
    document.getElementById('btn-local')?.addEventListener('click', () => {
      window.__LODYNEST_DESKTOP__?.switchMode({ mode: 'local' });
    });
    document.getElementById('btn-connect')?.addEventListener('click', () => {
      window.__LODYNEST_DESKTOP__?.openConnectServer?.();
    });
  </script>
</body>
</html>`;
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
