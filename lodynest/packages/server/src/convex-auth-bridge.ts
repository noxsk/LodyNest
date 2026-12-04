import http from 'node:http';
import type { BlobAuthResult } from '../../blob-edge/src/index.ts';

export interface ConvexSessionBridgeOptions {
  convexHttpPort: number;
  cacheTtlMs?: number;
}

interface CachedDecision {
  result: BlobAuthResult;
  expiresAt: number;
}

/**
 * Creates a cached `verifySessionToken` callback for `@lodynest/blob-edge` that
 * authenticates Better Auth session cookies / Bearer tokens and CLI API tokens
 * against the local loopback Convex HTTP Action port (`127.0.0.1:<convexHttpPort>`).
 */
export function createConvexSessionVerifier(options: ConvexSessionBridgeOptions) {
  const ttlMs = options.cacheTtlMs ?? 10_000;
  const cache = new Map<string, CachedDecision>();

  return async function verifySessionToken(input: {
    token: string;
    workspaceId: string;
  }): Promise<BlobAuthResult> {
    const key = `${input.workspaceId}\0${input.token}`;
    const now = Date.now();
    const cached = cache.get(key);
    if (cached && cached.expiresAt > now) {
      return cached.result;
    }

    try {
      const response = await fetch(
        `http://127.0.0.1:${options.convexHttpPort}/api/session/verify-token`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${input.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ workspaceId: input.workspaceId }),
          signal: AbortSignal.timeout(3_000),
        }
      );

      if (!response.ok) {
        return { allowed: false };
      }

      const data = (await response.json()) as { valid?: boolean; userId?: string };
      const result: BlobAuthResult = data.valid
        ? { allowed: true, userId: data.userId, scope: 'ordinary' }
        : { allowed: false };

      if (result.allowed) {
        if (cache.size >= 512) {
          const oldest = cache.keys().next().value;
          if (oldest !== undefined) cache.delete(oldest);
        }
        cache.set(key, { result, expiresAt: now + ttlMs });
      }
      return result;
    } catch {
      return { allowed: false };
    }
  };
}

/**
 * Proxies `POST /api/e2ee/machine-pairing/claim` from `@lodynest/blob-edge`
 * directly to the loopback Convex HTTP Action endpoint.
 */
export function createConvexHttpForwarder(convexHttpPort: number) {
  return function forwardToConvexHttp(
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): Promise<void> {
    return new Promise((resolve) => {
      const upstream = http.request(
        {
          hostname: '127.0.0.1',
          port: convexHttpPort,
          path: req.url,
          method: req.method,
          headers: { ...req.headers, host: `127.0.0.1:${convexHttpPort}` },
        },
        (upstreamRes) => {
          res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
          upstreamRes.pipe(res);
          upstreamRes.once('end', resolve);
        }
      );
      upstream.once('error', (err) => {
        if (!res.headersSent) {
          const payload = JSON.stringify({ error: 'convex_http_unavailable', detail: err.message });
          res.writeHead(502, {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Length': Buffer.byteLength(payload),
          });
          res.end(payload);
        } else {
          res.end();
        }
        resolve();
      });
      req.pipe(upstream);
    });
  };
}
