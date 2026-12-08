/**
 * Zero-upstream-edit wrapper around `Lody/apps/electron/src/main/services/system-proxy-env.ts`.
 *
 * Preserves 100% of upstream system-proxy resolution and loopback `NO_PROXY` guarantees while
 * injecting LodyNest's resilient loopback runtime artifacts relay (`LODY_RUNTIME_BASE_URL`)
 * right before the embedded Local CLI is spawned.
 */
import * as upstreamSystemProxy from '@lody-electron-upstream/main/services/system-proxy-env';
import { getDesktopRuntimeHooks } from './desktop-hooks.ts';

export const DEFAULT_SYSTEM_PROXY_PROBE_URLS = upstreamSystemProxy.DEFAULT_SYSTEM_PROXY_PROBE_URLS;
export const SYSTEM_PROXY_LOOKUP_TIMEOUT_MS = upstreamSystemProxy.SYSTEM_PROXY_LOOKUP_TIMEOUT_MS;
export const hasProxyEnv = upstreamSystemProxy.hasProxyEnv;
export const parseResolvedProxyRules = upstreamSystemProxy.parseResolvedProxyRules;

function isLoopbackBaseUrl(value: string | undefined): boolean {
  if (!value?.trim()) return false;
  try {
    const parsed = new URL(value.trim());
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    return host === '127.0.0.1' || host === 'localhost' || host === '::1';
  } catch {
    return false;
  }
}

export async function resolveSystemProxyEnv(
  probeUrls?: readonly string[],
  options?: Parameters<typeof upstreamSystemProxy.resolveSystemProxyEnv>[1]
): Promise<NodeJS.ProcessEnv> {
  const hooks = getDesktopRuntimeHooks();
  const [proxyEnv] = await Promise.all([
    upstreamSystemProxy.resolveSystemProxyEnv(probeUrls, options),
    hooks?.ensureRuntimeArtifactsRelay?.().catch(() => null),
  ]);
  const resolvedProxy = proxyEnv.HTTPS_PROXY ?? proxyEnv.HTTP_PROXY ?? proxyEnv.ALL_PROXY;
  if (resolvedProxy) {
    hooks?.setRuntimeArtifactsRelayProxy?.(resolvedProxy);
  }
  return proxyEnv;
}

export async function resolveSystemProxyEnvCached(
  probeUrls?: readonly string[],
  options?: Parameters<typeof upstreamSystemProxy.resolveSystemProxyEnvCached>[1]
): Promise<NodeJS.ProcessEnv> {
  const hooks = getDesktopRuntimeHooks();
  const [proxyEnv] = await Promise.all([
    upstreamSystemProxy.resolveSystemProxyEnvCached(probeUrls, options),
    hooks?.ensureRuntimeArtifactsRelay?.().catch(() => null),
  ]);
  const resolvedProxy = proxyEnv.HTTPS_PROXY ?? proxyEnv.HTTP_PROXY ?? proxyEnv.ALL_PROXY;
  if (resolvedProxy) {
    hooks?.setRuntimeArtifactsRelayProxy?.(resolvedProxy);
  }
  return proxyEnv;
}

export function applyProxyEnvFallback(env: NodeJS.ProcessEnv, proxyEnv: NodeJS.ProcessEnv): void {
  upstreamSystemProxy.applyProxyEnvFallback(env, proxyEnv);

  const hooks = getDesktopRuntimeHooks();
  if (!hooks) return;

  const effectiveProxy =
    env.HTTPS_PROXY ??
    env.https_proxy ??
    env.HTTP_PROXY ??
    env.http_proxy ??
    env.ALL_PROXY ??
    env.all_proxy;
  if (effectiveProxy) {
    hooks.setRuntimeArtifactsRelayProxy?.(effectiveProxy);
  }

  if (env.LODY_RUNTIME_RELAY_DISABLE === '1') {
    return;
  }

  const relayOrigin = hooks.getRuntimeArtifactsRelayOrigin?.();
  if (!relayOrigin) {
    return;
  }

  const configuredBaseUrl = env.LODY_RUNTIME_BASE_URL?.trim();
  if (configuredBaseUrl) {
    if (isLoopbackBaseUrl(configuredBaseUrl)) {
      // Preserve explicit loopback overrides (e.g. local test harnesses)
      return;
    }
    try {
      hooks.setRuntimeArtifactsRelayUpstream?.(configuredBaseUrl);
    } catch {
      // Ignore malformed shell override and keep default upstream
    }
  }

  env.LODY_RUNTIME_BASE_URL = relayOrigin;
}
