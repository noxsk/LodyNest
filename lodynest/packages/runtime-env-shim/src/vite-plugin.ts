import {
  COMPILE_TIME_FIXED_VITE_VARS,
  RUNTIME_ENV_GLOBAL_KEY,
  RUNTIME_SHIMMED_VITE_VARS,
  type RuntimeShimmedViteVar,
} from './constants.ts';

export interface RuntimeEnvShimPluginOptions {
  /** Additional VITE_* keys to rewrite to runtime global lookup. */
  extraRuntimeVars?: readonly string[];
  /** Override compile-time fixed values (defaults to `VITE_LODY_PLATFORM: 'cloud'`). */
  compileTimeFixed?: Readonly<Record<string, string>>;
}

export interface MinimalVitePlugin {
  name: string;
  enforce: 'pre';
  transform(code: string, id: string): { code: string; map: null } | undefined;
}

const TRANSFORMABLE_EXTENSIONS = /\.(?:[cm]?[jt]sx?)(?:\?.*)?$/;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Transforms upstream `import.meta.env.VITE_*` reads into runtime lookups on
 * `globalThis.__LODY_RUNTIME_ENV__` without modifying any upstream `Lody/` files.
 */
export function transformRuntimeEnvCode(
  code: string,
  options: RuntimeEnvShimPluginOptions = {}
): string | null {
  if (!code.includes('import.meta.env')) {
    return null;
  }

  const runtimeVars = new Set<string>([
    ...RUNTIME_SHIMMED_VITE_VARS,
    ...(options.extraRuntimeVars ?? []),
  ]);
  const fixedVars: Readonly<Record<string, string>> = {
    ...COMPILE_TIME_FIXED_VITE_VARS,
    ...(options.compileTimeFixed ?? {}),
  };

  let next = code;
  let changed = false;

  for (const [key, fixedValue] of Object.entries(fixedVars)) {
    const pattern = new RegExp(`\\bimport\\.meta\\.env\\.${escapeRegExp(key)}\\b`, 'g');
    const replaced = next.replace(pattern, JSON.stringify(fixedValue));
    if (replaced !== next) {
      next = replaced;
      changed = true;
    }
  }

  for (const key of runtimeVars) {
    if (Object.hasOwn(fixedVars, key)) continue;
    const pattern = new RegExp(`\\bimport\\.meta\\.env\\.${escapeRegExp(key)}\\b`, 'g');
    const replacement = `(globalThis.${RUNTIME_ENV_GLOBAL_KEY}?.${key})`;
    const replaced = next.replace(pattern, replacement);
    if (replaced !== next) {
      next = replaced;
      changed = true;
    }
  }

  return changed ? next : null;
}

export function lodyRuntimeEnvShimPlugin(
  options: RuntimeEnvShimPluginOptions = {}
): MinimalVitePlugin {
  return {
    name: 'lodynest-runtime-env-shim',
    enforce: 'pre',
    transform(code: string, id: string) {
      if (!TRANSFORMABLE_EXTENSIONS.test(id)) {
        return undefined;
      }
      const transformed = transformRuntimeEnvCode(code, options);
      if (transformed === null) {
        return undefined;
      }
      return { code: transformed, map: null };
    },
  };
}

export interface RuntimeEnvScriptOptions {
  /**
   * Explicit HTTPS origin (e.g. `https://1.2.3.4:8443`). When omitted, the emitted
   * browser script resolves `window.location.origin` dynamically at runtime so a
   * single prebuilt Web bundle adapts to any public IP / Tailscale IP / domain.
   */
  origin?: string;
  loroStreamsWsEnabled?: boolean;
  loroStreamsRpcLiveMode?: 'ws' | 'sse' | 'long-poll';
  irohRelays?: readonly string[];
  irohRelayToken?: string;
  overrides?: Partial<Record<RuntimeShimmedViteVar, string>>;
}

function safeJsonLiteral(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/**
 * Generates the synchronous `/runtime-env.js` payload loaded in `<head>` BEFORE
 * any ES module executes. Served from `'self'` so strict CSP `script-src 'self'`
 * permits it with zero per-deployment inline script hashes.
 */
export function renderRuntimeEnvScript(options: RuntimeEnvScriptOptions = {}): string {
  const staticOrigin = options.origin?.trim() ? options.origin.trim().replace(/\/+$/, '') : null;
  const wsEnabled = options.loroStreamsWsEnabled ? '1' : '0';
  const extras: Record<string, string> = {};

  if (options.loroStreamsRpcLiveMode) {
    extras.VITE_LORO_STREAMS_RPC_LIVE_MODE = options.loroStreamsRpcLiveMode;
  }
  if (options.irohRelays && options.irohRelays.length > 0) {
    extras.VITE_IROH_RELAYS = options.irohRelays.join(',');
  }
  if (options.irohRelayToken) {
    extras.VITE_IROH_RELAY_TOKEN = options.irohRelayToken;
  }
  if (options.overrides) {
    for (const [key, val] of Object.entries(options.overrides)) {
      if (typeof val === 'string') {
        extras[key] = val;
      }
    }
  }

  return [
    '(function () {',
    `  var origin = ${staticOrigin ? safeJsonLiteral(staticOrigin) : '(typeof window !== "undefined" && window.location && window.location.origin ? window.location.origin : "")'};`,
    '  var env = Object.assign({',
    '    VITE_LODY_PLATFORM: "cloud",',
    '    VITE_CONVEX_DEPLOY_URL: origin,',
    '    VITE_CONVEX_SITE_URL: origin,',
    '    VITE_SERVER_URL: origin,',
    '    VITE_API_BASE_URL: origin,',
    '    VITE_SITE_URL: origin,',
    '    VITE_LORO_STREAMS_BASE_URL: origin,',
    '    VITE_SESSION_SHARE_ORIGIN: origin,',
    `    VITE_LORO_STREAMS_WS_ENABLED: ${safeJsonLiteral(wsEnabled)},`,
    `  }, ${safeJsonLiteral(extras)});`,
    `  Object.defineProperty(globalThis, ${safeJsonLiteral(RUNTIME_ENV_GLOBAL_KEY)}, {`,
    '    value: Object.freeze(env),',
    '    writable: false,',
    '    configurable: false,',
    '    enumerable: true,',
    '  });',
    '})();',
    '',
  ].join('\n');
}
