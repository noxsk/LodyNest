/**
 * Single-Origin HTTPS Route Classifier for LodyNest.
 *
 * Unifies all 5 Lody backend planes under ONE `https://<public-ip>:<port>` origin
 * with zero path collisions — including body-level disambiguation of upstream
 * CLI's raw `POST /api/query` (`deviceAuth:validateCliToken`) and `POST /api/action`
 * (`github:associatePullRequestForCli`) vs Convex SDK RPC calls.
 */

export type RouteTarget =
  | 'builtin:healthz'
  | 'builtin:time'
  | 'builtin:runtime-env'
  | 'builtin:bootstrap'
  | 'convex-rpc'
  | 'convex-http'
  | 'streams'
  | 'blob-edge'
  | 'tailscale-preview'
  | 'iroh-relay'
  | 'web-spa';

/**
 * Upstream CLI sends raw POSTs to `${LODY_AUTH_SITE_URL}/api/query` and `/api/action`
 * WITHOUT the Convex SDK `format` field, expecting unwrapped HTTP Action responses.
 */
export const CLI_RAW_HTTP_ACTION_PATHS: ReadonlySet<string> = new Set([
  'deviceAuth:validateCliToken',
  'github:associatePullRequestForCli',
]);

const CONVEX_HTTP_PREFIXES = [
  '/api/auth/',
  '/api/cli/',
  '/api/loro-streams/',
  '/api/session-history/',
  '/api/session-preview/',
  '/api/session-automation/',
  '/api/machine-lifecycle/',
  '/api/account/',
  '/api/bug-reports/',
  '/api/github/',
  '/api/ios-simulator/',
  '/e2ee/workspaces/',
] as const;

const BLOB_EDGE_PREFIXES = [
  '/api/avatars/',
  '/api/workspaces/',
  '/api/share-deployments/',
  '/api/shares/',
  '/api/share-agent/',
] as const;

export function requiresBodyDisambiguation(method: string, pathname: string): boolean {
  return (
    method.toUpperCase() === 'POST' && (pathname === '/api/query' || pathname === '/api/action')
  );
}

export function disambiguateConvexPostTarget(rawJsonBody: string): 'convex-http' | 'convex-rpc' {
  try {
    const parsed = JSON.parse(rawJsonBody) as { path?: unknown; format?: unknown };
    if (
      parsed &&
      typeof parsed === 'object' &&
      parsed.format === undefined &&
      typeof parsed.path === 'string' &&
      CLI_RAW_HTTP_ACTION_PATHS.has(parsed.path)
    ) {
      return 'convex-http';
    }
  } catch {
    // Non-JSON or malformed body falls through to standard Convex RPC handler.
  }
  return 'convex-rpc';
}

export function classifyRoute(input: {
  method: string;
  pathname: string;
  isUpgrade?: boolean;
  irohEnabled?: boolean;
}): RouteTarget {
  const method = input.method.toUpperCase();
  const { pathname, isUpgrade = false, irohEnabled = false } = input;

  if (pathname === '/healthz') return 'builtin:healthz';
  if (pathname === '/api/time' && method === 'GET') return 'builtin:time';
  if (pathname === '/runtime-env.js' && method === 'GET') return 'builtin:runtime-env';
  if (pathname === '/bootstrap' || pathname.startsWith('/bootstrap/')) return 'builtin:bootstrap';

  // Loro Durable Streams + Ephemeral Presence
  if (pathname === '/ds' || pathname.startsWith('/ds/')) return 'streams';

  // Iroh Relay (only active when explicitly enabled with public-trusted cert)
  if (irohEnabled && (pathname === '/relay' || pathname === '/generate_204' || pathname === '/ping')) {
    return 'iroh-relay';
  }

  // Tailscale authenticated remote preview proxy
  if (pathname.startsWith('/preview-proxy/')) return 'tailscale-preview';

  // Convex WebSocket sync & RPC endpoints
  if (
    /^\/api\/[^/]+\/sync(?:\/|$)/.test(pathname) ||
    pathname === '/api/query' ||
    pathname === '/api/mutation' ||
    pathname === '/api/action' ||
    pathname.startsWith('/api/run/') ||
    pathname === '/api/shapes2' ||
    pathname === '/version'
  ) {
    return 'convex-rpc';
  }

  // Better Auth & Convex HTTP Actions
  if (
    pathname === '/api/auth' ||
    CONVEX_HTTP_PREFIXES.some((prefix) => pathname.startsWith(prefix))
  ) {
    return 'convex-http';
  }

  // Blob / Attachments / E2EE machine pairing claim ingress
  if (
    pathname === '/api/e2ee/machine-pairing/claim' ||
    BLOB_EDGE_PREFIXES.some((prefix) => pathname.startsWith(prefix))
  ) {
    return 'blob-edge';
  }

  if (isUpgrade) {
    return 'convex-rpc';
  }

  return 'web-spa';
}
