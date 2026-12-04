/**
 * Single Source of Truth for all `import.meta.env.VITE_*` variables consumed by
 * upstream `Lody/packages/components/src` and `Lody/apps/electron/src`.
 *
 * `scripts/check-vite-env-inventory.mjs` asserts that EVERY `VITE_*` reference in
 * upstream Lody belongs to one of these explicit categories so upstream drift is
 * caught immediately on sync.
 */

export const RUNTIME_ENV_GLOBAL_KEY = '__LODY_RUNTIME_ENV__';

/**
 * Rewritten by `lodyRuntimeEnvShimPlugin()` to read from
 * `globalThis.__LODY_RUNTIME_ENV__.<KEY>` at runtime (including module top-level
 * evaluations such as `convexClient`, `CLOUD_HTTP_PORT`, and `API_BASE_URL`).
 */
export const RUNTIME_SHIMMED_VITE_VARS = [
  'VITE_CONVEX_DEPLOY_URL',
  'VITE_CONVEX_SITE_URL',
  'VITE_SERVER_URL',
  'VITE_API_BASE_URL',
  'VITE_SITE_URL',
  'VITE_LORO_STREAMS_BASE_URL',
  'VITE_LORO_STREAMS_WS_ENABLED',
  'VITE_LORO_STREAMS_RPC_LIVE_MODE',
  'VITE_SESSION_SHARE_ORIGIN',
  'VITE_IROH_RELAYS',
  'VITE_IROH_RELAY_TOKEN',
] as const;

export type RuntimeShimmedViteVar = (typeof RUNTIME_SHIMMED_VITE_VARS)[number];

/**
 * Fixed at compile time in LodyNest cloud builds so dead local-OSS branches are
 * tree-shaken cleanly and `resolvePlatformKind(undefined) === 'local'` cannot fire.
 */
export const COMPILE_TIME_FIXED_VITE_VARS: Readonly<Record<string, string>> = {
  VITE_LODY_PLATFORM: 'cloud',
};

/**
 * Optional upstream third-party / telemetry / desktop-only variables that remain
 * intentionally unset (disabled) unless explicitly enabled by an operator.
 */
export const OPTIONAL_OR_DISABLED_VITE_VARS = [
  'VITE_PUBLIC_POSTHOG_HOST',
  'VITE_PUBLIC_POSTHOG_KEY',
  'VITE_GITHUB_APP_NAME',
  'VITE_ONESIGNAL_APP_ID',
  'VITE_ONESIGNAL_SAFARI_WEB_ID',
  'VITE_PUSH_VAPID_PUBLIC_KEY',
  'VITE_LODY_ELECTRON_LOCAL_DATA_PLANE',
  'VITE_ELECTRON_UPDATE_URL',
  'VITE_ELECTRON_UPDATE_CHANNEL',
  'VITE_LODY_RELEASE_CHANNEL',
  'VITE_LODY_ENV',
] as const;

export const KNOWN_UPSTREAM_VITE_VARS: ReadonlySet<string> = new Set<string>([
  ...RUNTIME_SHIMMED_VITE_VARS,
  ...Object.keys(COMPILE_TIME_FIXED_VITE_VARS),
  ...OPTIONAL_OR_DISABLED_VITE_VARS,
]);
