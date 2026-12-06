import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import tls from 'node:tls';
import { fileURLToPath } from 'node:url';

declare const __LODYNEST_DEFAULT_UPSTREAM_RUNTIME_BASE_URL__: string | undefined;

function resolveRelayModuleDir(): string {
  if (typeof __dirname === 'string' && __dirname.length > 0) {
    return __dirname;
  }
  try {
    const metaUrl = import.meta?.url;
    if (typeof metaUrl === 'string' && metaUrl.startsWith('file:')) {
      return path.dirname(fileURLToPath(metaUrl));
    }
  } catch {
    // Fall through to executable directory.
  }
  return path.dirname(process.execPath);
}

function resolveDefaultUpstreamRuntimeBaseUrl(): string {
  if (
    typeof __LODYNEST_DEFAULT_UPSTREAM_RUNTIME_BASE_URL__ === 'string' &&
    __LODYNEST_DEFAULT_UPSTREAM_RUNTIME_BASE_URL__.trim().length > 0
  ) {
    return __LODYNEST_DEFAULT_UPSTREAM_RUNTIME_BASE_URL__.trim().replace(/\/+$/u, '');
  }

  const moduleDir = resolveRelayModuleDir();
  const manifestCandidates = [
    path.resolve(moduleDir, '../runtime-origin.json'),
    path.resolve(moduleDir, '../vendor-cli/runtime-origin.json'),
  ];
  for (const manifestPath of manifestCandidates) {
    try {
      if (!fs.existsSync(manifestPath)) continue;
      const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
        defaultUpstreamBaseUrl?: unknown;
      };
      if (
        typeof parsed.defaultUpstreamBaseUrl === 'string' &&
        parsed.defaultUpstreamBaseUrl.trim().length > 0
      ) {
        return parsed.defaultUpstreamBaseUrl.trim().replace(/\/+$/u, '');
      }
    } catch {
      // Ignore malformed manifest and try remaining sources.
    }
  }

  const upstreamSourceCandidates = [
    process.env.LODY_UPSTREAM_DIR?.trim()
      ? path.resolve(process.env.LODY_UPSTREAM_DIR.trim(), 'packages/platform/src/runtime-artifacts.ts')
      : undefined,
    path.resolve(moduleDir, '../../../../packages/platform/src/runtime-artifacts.ts'),
    path.resolve(moduleDir, '../../../../Lody/packages/platform/src/runtime-artifacts.ts'),
  ].filter((candidate): candidate is string => Boolean(candidate));

  for (const sourcePath of upstreamSourceCandidates) {
    try {
      if (!fs.existsSync(sourcePath)) continue;
      const content = fs.readFileSync(sourcePath, 'utf8');
      const match = /DEFAULT_RUNTIME_ARTIFACTS_BASE_URL\s*=\s*['"]([^'"]+)['"]/u.exec(content);
      if (match?.[1]) {
        return match[1].trim().replace(/\/+$/u, '');
      }
    } catch {
      // Ignore unreadable source candidate and try next.
    }
  }

  return '';
}

export const DEFAULT_UPSTREAM_RUNTIME_BASE_URL = resolveDefaultUpstreamRuntimeBaseUrl();
export const DEFAULT_RUNTIME_RELAY_CHUNK_SIZE = 2 * 1024 * 1024; // 2 MiB
export const DEFAULT_RUNTIME_RELAY_CONCURRENCY = 3;
export const DEFAULT_RUNTIME_RELAY_MAX_ATTEMPTS = 8;
export const DEFAULT_RUNTIME_RELAY_HEAD_TIMEOUT_MS = 15_000;
export const DEFAULT_RUNTIME_RELAY_CHUNK_IDLE_TIMEOUT_MS = 20_000;
export const DEFAULT_RUNTIME_RELAY_SMALL_BODY_LIMIT = 4 * 1024 * 1024;
const MAX_REDIRECTS = 5;

const DEFAULT_ALLOWED_PATH_PREFIXES = ['/api/runtimes/', '/install.sh', '/install.ps1'] as const;

export interface RelayFetchResponse {
  status: number;
  headers: Headers;
  body: ReadableStream<Uint8Array> | null;
  arrayBuffer?: () => Promise<ArrayBuffer>;
}

export type RelayFetchImpl = (
  url: string,
  init: {
    method: 'GET' | 'HEAD';
    headers?: Record<string, string>;
    signal?: AbortSignal;
    redirect?: 'follow';
  }
) => Promise<RelayFetchResponse>;

export interface RuntimeArtifactsRelayOptions {
  /** Upstream runtime artifacts origin (defaults to upstream `packages/platform/src/runtime-artifacts.ts`). */
  upstreamBaseUrl?: string;
  /** Optional dynamic upstream getter (overrides `upstreamBaseUrl` when set). */
  getUpstreamBaseUrl?: () => string;
  /** Optional primary Fetch implementation (e.g. Electron Chromium `net.fetch`). */
  primaryFetch?: RelayFetchImpl;
  /** Optional proxy URL resolver (falls back to `HTTPS_PROXY`/`HTTP_PROXY`/`ALL_PROXY`). */
  getProxyUrl?: (targetUrl: string) => string | undefined;
  /** Chunk size in bytes for bounded Range downloads (default: 2 MiB). */
  chunkSizeBytes?: number;
  /** Maximum concurrent in-flight Range chunk fetches (default: 3). */
  concurrency?: number;
  /** Maximum attempts per HEAD / chunk request (default: 8). */
  maxAttempts?: number;
  /** Initial retry delay in ms (linear/capped backoff, default: 250ms). */
  retryBaseDelayMs?: number;
  /** Timeout for HEAD/non-ranged headers in ms (default: 15s). */
  headTimeoutMs?: number;
  /** Idle timeout while receiving a chunk body in ms (default: 20s). */
  chunkIdleTimeoutMs?: number;
  /** Allowed request path prefixes on the upstream origin. */
  allowedPathPrefixes?: readonly string[];
  /** Optional diagnostic logger callback. */
  onLog?: (level: 'info' | 'warn', message: string) => void;
}

export interface RuntimeArtifactsRelayHandle {
  origin: string;
  port: number;
  getUpstreamBaseUrl: () => string;
  setUpstreamBaseUrl: (nextBaseUrl: string) => void;
  setFallbackProxyUrl: (proxyUrl: string | undefined) => void;
  close: () => Promise<void>;
}

export interface ParsedByteRange {
  start: number;
  end: number;
}

export function normalizeRelayUpstreamBaseUrl(value?: string | null): string {
  const trimmed = value?.trim() || DEFAULT_UPSTREAM_RUNTIME_BASE_URL;
  if (!trimmed) {
    throw new Error(
      'Missing default upstream runtime base URL. Set LODY_RUNTIME_BASE_URL or rebuild with upstream runtime metadata.'
    );
  }
  const normalized = trimmed.replace(/\/+$/u, '');
  const parsed = new URL(normalized);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`Unsupported runtime relay upstream protocol: ${parsed.protocol}`);
  }
  return normalized;
}

export function isLoopbackUrl(value?: string | null): boolean {
  if (!value?.trim()) return false;
  try {
    const parsed = new URL(value.trim());
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    return host === '127.0.0.1' || host === 'localhost' || host === '::1';
  } catch {
    return false;
  }
}

export function ensureLoopbackNoProxy(env: NodeJS.ProcessEnv): void {
  const required = ['127.0.0.1', 'localhost', '::1'];
  const existing = (env.NO_PROXY ?? env.no_proxy ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  const lowerSet = new Set(existing.map((entry) => entry.toLowerCase()));
  for (const host of required) {
    if (!lowerSet.has(host)) {
      existing.push(host);
      lowerSet.add(host);
    }
  }
  const merged = existing.join(',');
  env.NO_PROXY = merged;
  env.no_proxy = merged;
}

/**
 * Parses a single RFC 9110 `Range: bytes=...` header against a known `totalSize`.
 * Returns `'none'` when absent, `'unsatisfiable'` when invalid/out-of-bounds,
 * or `{ start, end }` (inclusive byte indices).
 */
export function parseSingleByteRange(
  rangeHeader: string | undefined,
  totalSize: number
): 'none' | 'unsatisfiable' | ParsedByteRange {
  if (!rangeHeader?.trim()) return 'none';
  if (!Number.isInteger(totalSize) || totalSize <= 0) return 'unsatisfiable';
  const match = /^bytes=([^,]+)$/i.exec(rangeHeader.trim());
  if (!match?.[1]) return 'unsatisfiable';
  const spec = match[1].trim();
  const dashIdx = spec.indexOf('-');
  if (dashIdx === -1) return 'unsatisfiable';
  const rawStart = spec.slice(0, dashIdx).trim();
  const rawEnd = spec.slice(dashIdx + 1).trim();

  if (rawStart === '' && rawEnd !== '') {
    // Suffix range: bytes=-N
    if (!/^\d+$/u.test(rawEnd)) return 'unsatisfiable';
    const suffix = Number(rawEnd);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return 'unsatisfiable';
    const start = Math.max(0, totalSize - suffix);
    return { start, end: totalSize - 1 };
  }

  if (!/^\d+$/u.test(rawStart)) return 'unsatisfiable';
  const start = Number(rawStart);
  if (!Number.isSafeInteger(start) || start < 0 || start >= totalSize) {
    return 'unsatisfiable';
  }

  if (rawEnd === '') {
    return { start, end: totalSize - 1 };
  }

  if (!/^\d+$/u.test(rawEnd)) return 'unsatisfiable';
  const requestedEnd = Number(rawEnd);
  if (!Number.isSafeInteger(requestedEnd) || requestedEnd < start) {
    return 'unsatisfiable';
  }
  return { start, end: Math.min(requestedEnd, totalSize - 1) };
}

function matchesNoProxy(hostname: string, port: string, noProxyRaw: string | undefined): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === '127.0.0.1' || host === 'localhost' || host === '::1') return true;
  if (!noProxyRaw?.trim()) return false;
  for (const rawEntry of noProxyRaw.split(',')) {
    const entry = rawEntry.trim().toLowerCase();
    if (!entry) continue;
    if (entry === '*') return true;
    const colonIdx = entry.lastIndexOf(':');
    let ruleHost = entry;
    let rulePort: string | undefined;
    if (colonIdx > 0 && !entry.endsWith(']')) {
      ruleHost = entry.slice(0, colonIdx);
      rulePort = entry.slice(colonIdx + 1);
    }
    if (rulePort && port && rulePort !== port) continue;
    const cleanRule = ruleHost.replace(/^\./, '').replace(/^\[|\]$/g, '');
    if (host === cleanRule || host.endsWith(`.${cleanRule}`)) {
      return true;
    }
  }
  return false;
}

export function resolveEnvProxyForUrl(
  targetUrl: string,
  env: NodeJS.ProcessEnv = process.env,
  fallbackProxyUrl?: string
): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return undefined;
  }
  const effectivePort = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
  if (matchesNoProxy(parsed.hostname, effectivePort, env.NO_PROXY ?? env.no_proxy)) {
    return undefined;
  }
  const candidate =
    parsed.protocol === 'https:'
      ? env.HTTPS_PROXY ?? env.https_proxy ?? env.ALL_PROXY ?? env.all_proxy ?? fallbackProxyUrl
      : env.HTTP_PROXY ?? env.http_proxy ?? env.ALL_PROXY ?? env.all_proxy ?? fallbackProxyUrl;
  const trimmed = candidate?.trim();
  if (!trimmed) return undefined;
  try {
    const proxyParsed = new URL(trimmed);
    if (proxyParsed.protocol !== 'http:' && proxyParsed.protocol !== 'https:') {
      return undefined;
    }
    return trimmed;
  } catch {
    return undefined;
  }
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || (status >= 500 && status <= 599);
}

function isAbortError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  return (
    error instanceof Error &&
    (error.name === 'AbortError' ||
      (error as { code?: string }).code === 'ABORT_ERR')
  );
}

function waitWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function computeRetryDelayMs(attempt: number, baseDelayMs: number, retryAfterHeader?: string | null): number {
  if (retryAfterHeader) {
    const secs = Number(retryAfterHeader.trim());
    if (Number.isFinite(secs) && secs >= 0) {
      return Math.min(5_000, Math.round(secs * 1000));
    }
  }
  const linear = Math.min(3_000, baseDelayMs * attempt);
  const jitter = Math.floor(Math.random() * Math.max(25, Math.floor(baseDelayMs / 2)));
  return linear + jitter;
}

function buildProxyAuthHeader(proxyUrl: URL): string | undefined {
  if (!proxyUrl.username && !proxyUrl.password) return undefined;
  const creds = `${decodeURIComponent(proxyUrl.username)}:${decodeURIComponent(proxyUrl.password)}`;
  return `Basic ${Buffer.from(creds, 'utf8').toString('base64')}`;
}

async function openHttpConnectTunnel(
  proxyUrl: URL,
  targetHost: string,
  targetPort: number,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<net.Socket> {
  return await new Promise<net.Socket>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
      return;
    }
    const proxyPort = proxyUrl.port
      ? Number(proxyUrl.port)
      : proxyUrl.protocol === 'https:'
        ? 443
        : 80;
    const auth = buildProxyAuthHeader(proxyUrl);
    const transport = proxyUrl.protocol === 'https:' ? https : http;
    const connectHost = targetHost.includes(':') ? `[${targetHost}]` : targetHost;

    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      fn();
    };

    const req = transport.request({
      host: proxyUrl.hostname.replace(/^\[|\]$/g, ''),
      port: proxyPort,
      method: 'CONNECT',
      path: `${connectHost}:${targetPort}`,
      headers: {
        Host: `${connectHost}:${targetPort}`,
        ...(auth ? { 'Proxy-Authorization': auth } : {}),
      },
      agent: false,
    });

    const onAbort = () => {
      req.destroy(new DOMException('Proxy CONNECT aborted', 'AbortError'));
      finish(() => reject(signal?.reason ?? new DOMException('Aborted', 'AbortError')));
    };
    const timer = setTimeout(() => {
      req.destroy(new Error(`Proxy CONNECT timed out after ${timeoutMs}ms`));
      finish(() => reject(new Error(`Proxy CONNECT timed out after ${timeoutMs}ms`)));
    }, timeoutMs);

    signal?.addEventListener('abort', onAbort, { once: true });

    req.once('connect', (res, socket, head) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        finish(() =>
          reject(new Error(`Proxy CONNECT rejected with HTTP ${res.statusCode ?? 0}`))
        );
        return;
      }
      if (head.length > 0) {
        socket.unshift(head);
      }
      finish(() => resolve(socket));
    });

    req.on('error', (error) => {
      finish(() => reject(error));
    });
    req.end();
  });
}

interface BufferedHttpResponse {
  status: number;
  headers: Headers;
  body: Buffer;
}

/**
 * Fresh-socket (`agent: false`, `Connection: close`) HTTP/HTTPS client with native
 * HTTP `CONNECT` proxy tunneling, redirect following, and strict idle timeout.
 * Zero external dependencies — works identically in Node 22/24/26, SEA, and Electron Main.
 */
async function performDirectNodeRequest(options: {
  url: string;
  method: 'GET' | 'HEAD';
  headers?: Record<string, string>;
  proxyUrl?: string;
  idleTimeoutMs: number;
  maxBytes?: number;
  signal?: AbortSignal;
  redirectDepth?: number;
}): Promise<BufferedHttpResponse> {
  const redirectDepth = options.redirectDepth ?? 0;
  const parsed = new URL(options.url);
  const proxyParsed = options.proxyUrl ? new URL(options.proxyUrl) : null;

  let tunnelSocket: net.Socket | undefined;
  let tlsSocket: tls.TLSSocket | undefined;

  try {
    const reqHeaders: Record<string, string> = {
      'user-agent': 'LodyNest-RuntimeRelay/1.0',
      'accept-encoding': 'identity',
      connection: 'close',
      ...(options.headers ?? {}),
    };

    let requestOptions: https.RequestOptions;
    let useHttps = parsed.protocol === 'https:';

    if (proxyParsed && useHttps) {
      const targetPort = parsed.port ? Number(parsed.port) : 443;
      const targetHost = parsed.hostname.replace(/^\[|\]$/g, '');
      tunnelSocket = await openHttpConnectTunnel(
        proxyParsed,
        targetHost,
        targetPort,
        options.idleTimeoutMs,
        options.signal
      );
      tlsSocket = tls.connect({
        socket: tunnelSocket,
        servername: net.isIP(targetHost) ? undefined : targetHost,
      });
      const establishedTls = tlsSocket;
      requestOptions = {
        protocol: 'https:',
        hostname: targetHost,
        port: targetPort,
        method: options.method,
        path: `${parsed.pathname}${parsed.search}`,
        headers: {
          ...reqHeaders,
          host: parsed.host,
        },
        agent: false,
        createConnection: () => establishedTls,
      };
    } else if (proxyParsed && !useHttps) {
      const proxyAuth = buildProxyAuthHeader(proxyParsed);
      useHttps = proxyParsed.protocol === 'https:';
      requestOptions = {
        protocol: proxyParsed.protocol,
        hostname: proxyParsed.hostname.replace(/^\[|\]$/g, ''),
        port: proxyParsed.port ? Number(proxyParsed.port) : useHttps ? 443 : 80,
        method: options.method,
        path: parsed.href,
        headers: {
          ...reqHeaders,
          host: parsed.host,
          ...(proxyAuth ? { 'proxy-authorization': proxyAuth } : {}),
        },
        agent: false,
      };
    } else {
      requestOptions = {
        protocol: parsed.protocol,
        hostname: parsed.hostname.replace(/^\[|\]$/g, ''),
        port: parsed.port ? Number(parsed.port) : useHttps ? 443 : 80,
        method: options.method,
        path: `${parsed.pathname}${parsed.search}`,
        headers: reqHeaders,
        agent: false,
      };
    }

    const result = await new Promise<BufferedHttpResponse>((resolve, reject) => {
      if (options.signal?.aborted) {
        reject(options.signal.reason ?? new DOMException('Aborted', 'AbortError'));
        return;
      }

      const transport = useHttps ? https : http;
      const req = transport.request(requestOptions);
      let settled = false;
      let activeRes: http.IncomingMessage | undefined;

      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(idleTimer);
        options.signal?.removeEventListener('abort', onAbort);
        fn();
      };

      const failAndDestroy = (err: Error) => {
        activeRes?.destroy(err);
        req.destroy(err);
        tlsSocket?.destroy();
        tunnelSocket?.destroy();
        finish(() => reject(err));
      };

      let idleTimer = setTimeout(
        () => failAndDestroy(new Error(`Upstream request timed out after ${options.idleTimeoutMs}ms`)),
        options.idleTimeoutMs
      );
      const resetIdle = () => {
        clearTimeout(idleTimer);
        idleTimer = setTimeout(
          () => failAndDestroy(new Error(`Upstream stream stalled for ${options.idleTimeoutMs}ms`)),
          options.idleTimeoutMs
        );
      };

      const onAbort = () => {
        const err =
          options.signal?.reason instanceof Error
            ? options.signal.reason
            : new DOMException('Aborted', 'AbortError');
        failAndDestroy(err);
      };
      options.signal?.addEventListener('abort', onAbort, { once: true });

      tunnelSocket?.on('error', (error) => {
        failAndDestroy(error);
      });
      tlsSocket?.on('error', (error) => {
        failAndDestroy(error);
      });
      req.on('error', (error) => {
        failAndDestroy(error);
      });

      req.once('response', (res) => {
        activeRes = res;
        resetIdle();
        const headers = new Headers();
        for (const [key, value] of Object.entries(res.headers)) {
          if (value === undefined) continue;
          if (Array.isArray(value)) {
            for (const item of value) headers.append(key, item);
          } else {
            headers.set(key, value);
          }
        }
        const status = res.statusCode ?? 0;

        if (options.method === 'HEAD' || (status >= 300 && status < 400 && headers.has('location'))) {
          res.resume();
          res.once('end', () => {
            finish(() => resolve({ status, headers, body: Buffer.alloc(0) }));
          });
          res.on('error', (error) => failAndDestroy(error));
          return;
        }

        const chunks: Buffer[] = [];
        let receivedBytes = 0;
        let endedCleanly = false;

        res.on('data', (chunk: Buffer | string) => {
          resetIdle();
          const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
          receivedBytes += buf.byteLength;
          if (options.maxBytes !== undefined && receivedBytes > options.maxBytes) {
            failAndDestroy(
              new Error(`Upstream response exceeded limit (${receivedBytes} > ${options.maxBytes})`)
            );
            return;
          }
          chunks.push(buf);
        });

        res.once('end', () => {
          endedCleanly = true;
          if (!res.complete) {
            failAndDestroy(new Error('Upstream HTTP response truncated before completion'));
            return;
          }
          const contentEncoding = (headers.get('content-encoding') ?? '').trim().toLowerCase();
          const isIdentityEncoding = !contentEncoding || contentEncoding === 'identity';
          const expectedLenHeader = headers.get('content-length');
          if (isIdentityEncoding && expectedLenHeader && /^\d+$/u.test(expectedLenHeader.trim())) {
            const expectedLen = Number(expectedLenHeader.trim());
            if (receivedBytes !== expectedLen) {
              failAndDestroy(
                new Error(
                  `Upstream content-length mismatch (received ${receivedBytes}, expected ${expectedLen})`
                )
              );
              return;
            }
          }
          finish(() => resolve({ status, headers, body: Buffer.concat(chunks, receivedBytes) }));
        });

        res.once('aborted', () => {
          failAndDestroy(new Error('Upstream connection aborted mid-stream'));
        });

        res.once('close', () => {
          if (!endedCleanly && !settled) {
            failAndDestroy(new Error('Upstream socket closed prematurely'));
          }
        });

        res.on('error', (error) => {
          failAndDestroy(error);
        });
      });

      req.end();
    });

    if (
      result.status >= 300 &&
      result.status < 400 &&
      result.headers.has('location') &&
      redirectDepth < MAX_REDIRECTS
    ) {
      const nextUrl = new URL(result.headers.get('location')!, parsed).href;
      return await performDirectNodeRequest({
        ...options,
        url: nextUrl,
        redirectDepth: redirectDepth + 1,
      });
    }

    return result;
  } catch (error) {
    tlsSocket?.destroy();
    tunnelSocket?.destroy();
    throw error;
  }
}

async function performPrimaryFetchRequest(options: {
  fetchImpl: RelayFetchImpl;
  url: string;
  method: 'GET' | 'HEAD';
  headers?: Record<string, string>;
  idleTimeoutMs: number;
  maxBytes?: number;
  signal?: AbortSignal;
}): Promise<BufferedHttpResponse> {
  const timeoutController = new AbortController();
  const combinedSignal = options.signal
    ? AbortSignal.any([options.signal, timeoutController.signal])
    : timeoutController.signal;

  let idleTimer = setTimeout(
    () =>
      timeoutController.abort(
        new Error(`Primary fetch timed out after ${options.idleTimeoutMs}ms`)
      ),
    options.idleTimeoutMs
  );
  const resetIdle = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(
      () =>
        timeoutController.abort(
          new Error(`Primary fetch stream stalled for ${options.idleTimeoutMs}ms`)
        ),
      options.idleTimeoutMs
    );
  };

  try {
    const response = await options.fetchImpl(options.url, {
      method: options.method,
      headers: options.headers,
      signal: combinedSignal,
      redirect: 'follow',
    });
    resetIdle();

    if (options.method === 'HEAD') {
      await response.body?.cancel().catch(() => undefined);
      return { status: response.status, headers: response.headers, body: Buffer.alloc(0) };
    }

    let body: Buffer;
    if (response.body) {
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let receivedBytes = 0;
      try {
        for (;;) {
          const part = await reader.read();
          resetIdle();
          if (part.done) break;
          receivedBytes += part.value.byteLength;
          if (options.maxBytes !== undefined && receivedBytes > options.maxBytes) {
            throw new Error(
              `Primary fetch response exceeded limit (${receivedBytes} > ${options.maxBytes})`
            );
          }
          chunks.push(part.value);
        }
      } finally {
        reader.releaseLock();
      }
      body = Buffer.concat(chunks, receivedBytes);
    } else if (response.arrayBuffer) {
      body = Buffer.from(await response.arrayBuffer());
    } else {
      body = Buffer.alloc(0);
    }

    const contentEncoding = (response.headers.get('content-encoding') ?? '').trim().toLowerCase();
    const isIdentityEncoding = !contentEncoding || contentEncoding === 'identity';
    const expectedLenHeader = response.headers.get('content-length');
    if (isIdentityEncoding && expectedLenHeader && /^\d+$/u.test(expectedLenHeader.trim())) {
      const expectedLen = Number(expectedLenHeader.trim());
      if (body.byteLength !== expectedLen) {
        throw new Error(
          `Primary fetch content-length mismatch (received ${body.byteLength}, expected ${expectedLen})`
        );
      }
    }

    return { status: response.status, headers: response.headers, body };
  } finally {
    clearTimeout(idleTimer);
  }
}

function formatShortError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const parts = [error.message];
  const cause = (error as { cause?: unknown }).cause;
  if (cause instanceof Error && cause.message && cause.message !== error.message) {
    parts.push(`cause=${cause.message}`);
  }
  const code = (error as { code?: string }).code ?? (cause as { code?: string } | undefined)?.code;
  if (code) parts.push(`code=${code}`);
  return parts.join('; ');
}

function copySafeResponseHeaders(upstreamHeaders: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of ['content-type', 'etag', 'cache-control', 'last-modified', 'accept-ranges']) {
    const val = upstreamHeaders.get(name);
    if (val) out[name] = val;
  }
  return out;
}

function writeBufferWithBackpressure(res: http.ServerResponse, buf: Buffer, signal: AbortSignal): Promise<void> {
  if (signal.aborted || res.destroyed || res.writableEnded) {
    return Promise.reject(new DOMException('Client disconnected', 'AbortError'));
  }
  if (res.write(buf)) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      res.off('drain', onDrain);
      res.off('close', onClose);
      res.off('error', onError);
      signal.removeEventListener('abort', onAbort);
    };
    const onDrain = () => {
      cleanup();
      resolve();
    };
    const onClose = () => {
      cleanup();
      reject(new DOMException('Client closed stream', 'AbortError'));
    };
    const onError = (err: Error) => {
      cleanup();
      reject(err);
    };
    const onAbort = () => {
      cleanup();
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    res.once('drain', onDrain);
    res.once('close', onClose);
    res.once('error', onError);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function writeJsonError(res: http.ServerResponse, status: number, message: string): void {
  if (res.headersSent || res.writableEnded || res.destroyed) return;
  const payload = JSON.stringify({ error: message });
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(Buffer.byteLength(payload)),
    'cache-control': 'no-store',
  });
  res.end(payload);
}

/**
 * Starts a resilient loopback HTTP relay (`http://127.0.0.1:<port>`) for Lody managed
 * runtime artifacts (`LODY_RUNTIME_BASE_URL`).
 *
 * Why this exists:
 * Upstream Lody's `ManagedAgentRuntimeManager` downloads 17–160 MiB `.tar.zst` archives
 * in a single uninterrupted HTTP stream with no retry-on-stream-error. On proxy/VPN/CDN
 * paths that intermittently reset long TCP/TLS streams (`UND_ERR_SOCKET`, `bad decrypt`,
 * `ECONNRESET`), downloads fail repeatedly.
 *
 * This relay transparently partitions range-capable artifacts into bounded chunks
 * (default 2 MiB) fetched with ordered prefetch + per-chunk integrity verification +
 * automatic multi-attempt retry and fresh-socket fallback, delivering one seamless,
 * byte-exact `200`/`206` stream back to the local Lody CLI.
 */
export async function startRuntimeArtifactsRelay(
  options: RuntimeArtifactsRelayOptions = {}
): Promise<RuntimeArtifactsRelayHandle> {
  let currentUpstream = normalizeRelayUpstreamBaseUrl(options.upstreamBaseUrl);
  let fallbackProxyUrl: string | undefined;

  const chunkSizeBytes = Math.max(
    1024,
    options.chunkSizeBytes ?? DEFAULT_RUNTIME_RELAY_CHUNK_SIZE
  );
  const concurrency = Math.max(1, Math.min(8, options.concurrency ?? DEFAULT_RUNTIME_RELAY_CONCURRENCY));
  const maxAttempts = Math.max(1, options.maxAttempts ?? DEFAULT_RUNTIME_RELAY_MAX_ATTEMPTS);
  const retryBaseDelayMs = Math.max(0, options.retryBaseDelayMs ?? 250);
  const headTimeoutMs = Math.max(1_000, options.headTimeoutMs ?? DEFAULT_RUNTIME_RELAY_HEAD_TIMEOUT_MS);
  const chunkIdleTimeoutMs = Math.max(
    1_000,
    options.chunkIdleTimeoutMs ?? DEFAULT_RUNTIME_RELAY_CHUNK_IDLE_TIMEOUT_MS
  );
  const allowedPrefixes = options.allowedPathPrefixes ?? DEFAULT_ALLOWED_PATH_PREFIXES;

  const getUpstreamBaseUrl = (): string => {
    if (options.getUpstreamBaseUrl) {
      return normalizeRelayUpstreamBaseUrl(options.getUpstreamBaseUrl());
    }
    return currentUpstream;
  };

  const resolveProxyForTarget = (targetUrl: string): string | undefined => {
    if (options.getProxyUrl) {
      const explicit = options.getProxyUrl(targetUrl);
      if (explicit) return explicit;
    }
    return resolveEnvProxyForUrl(targetUrl, process.env, fallbackProxyUrl);
  };

  const fetchWithDualTransport = async (params: {
    url: string;
    method: 'GET' | 'HEAD';
    headers?: Record<string, string>;
    idleTimeoutMs: number;
    maxBytes?: number;
    signal: AbortSignal;
    attempt: number;
  }): Promise<BufferedHttpResponse> => {
    // When a primary fetch (e.g. Electron Chromium net.fetch) is provided, use it first
    // so OS PAC/SOCKS5/NTLM/system proxy rules work automatically. If it fails on early
    // attempts, alternate with fresh HTTP/1.1 Connection:close Node sockets on even retries
    // to bypass degraded H2/keep-alive sessions.
    const usePrimary =
      Boolean(options.primaryFetch) && (params.attempt <= 2 || params.attempt % 2 === 1);
    if (usePrimary && options.primaryFetch) {
      return await performPrimaryFetchRequest({
        fetchImpl: options.primaryFetch,
        url: params.url,
        method: params.method,
        headers: params.headers,
        idleTimeoutMs: params.idleTimeoutMs,
        maxBytes: params.maxBytes,
        signal: params.signal,
      });
    }
    return await performDirectNodeRequest({
      url: params.url,
      method: params.method,
      headers: params.headers,
      proxyUrl: resolveProxyForTarget(params.url),
      idleTimeoutMs: params.idleTimeoutMs,
      maxBytes: params.maxBytes,
      signal: params.signal,
    });
  };

  const retryableRequest = async (params: {
    label: string;
    url: string;
    method: 'GET' | 'HEAD';
    headers?: Record<string, string>;
    idleTimeoutMs: number;
    maxBytes?: number;
    signal: AbortSignal;
    validate?: (res: BufferedHttpResponse) => string | null;
  }): Promise<BufferedHttpResponse> => {
    let lastError: Error | undefined;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      if (params.signal.aborted) {
        throw params.signal.reason ?? new DOMException('Aborted', 'AbortError');
      }
      try {
        const res = await fetchWithDualTransport({
          url: params.url,
          method: params.method,
          headers: params.headers,
          idleTimeoutMs: params.idleTimeoutMs,
          maxBytes: params.maxBytes,
          signal: params.signal,
          attempt,
        });

        if (isRetryableStatus(res.status)) {
          const msg = `HTTP ${res.status}`;
          lastError = new Error(`${params.label} failed with ${msg}`);
          if (attempt < maxAttempts) {
            const delay = computeRetryDelayMs(
              attempt,
              retryBaseDelayMs,
              res.headers.get('retry-after')
            );
            options.onLog?.('warn', `[runtime-relay] retry ${attempt}/${maxAttempts} ${params.label}: ${msg}`);
            await waitWithAbort(delay, params.signal);
            continue;
          }
          return res;
        }

        const validationError = params.validate?.(res) ?? null;
        if (validationError) {
          lastError = new Error(`${params.label}: ${validationError}`);
          if (attempt < maxAttempts) {
            const delay = computeRetryDelayMs(attempt, retryBaseDelayMs);
            options.onLog?.(
              'warn',
              `[runtime-relay] retry ${attempt}/${maxAttempts} ${params.label}: ${validationError}`
            );
            await waitWithAbort(delay, params.signal);
            continue;
          }
          throw lastError;
        }

        return res;
      } catch (error) {
        if (isAbortError(error, params.signal)) {
          throw error;
        }
        lastError = error instanceof Error ? error : new Error(String(error));
        if (attempt < maxAttempts) {
          const delay = computeRetryDelayMs(attempt, retryBaseDelayMs);
          options.onLog?.(
            'warn',
            `[runtime-relay] retry ${attempt}/${maxAttempts} ${params.label}: ${formatShortError(lastError)}`
          );
          await waitWithAbort(delay, params.signal);
          continue;
        }
      }
    }
    throw lastError ?? new Error(`${params.label} failed after ${maxAttempts} attempts`);
  };

  const handleRequest = async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
    const method = (req.method ?? 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      writeJsonError(res, 405, 'method_not_allowed');
      return;
    }

    const rawUrl = req.url ?? '/';
    // Reject protocol-relative paths or non-root paths to prevent SSRF/origin escapes.
    if (!rawUrl.startsWith('/') || rawUrl.startsWith('//') || rawUrl.includes('\\')) {
      writeJsonError(res, 400, 'invalid_request_path');
      return;
    }

    const upstreamBase = getUpstreamBaseUrl();
    const upstreamOrigin = new URL(upstreamBase).origin;
    let targetUrl: URL;
    try {
      targetUrl = new URL(rawUrl, `${upstreamBase}/`);
    } catch {
      writeJsonError(res, 400, 'invalid_request_url');
      return;
    }
    if (targetUrl.origin !== upstreamOrigin) {
      writeJsonError(res, 403, 'cross_origin_forbidden');
      return;
    }
    if (
      allowedPrefixes.length > 0 &&
      !allowedPrefixes.some(
        (prefix) => targetUrl.pathname === prefix || targetUrl.pathname.startsWith(prefix)
      )
    ) {
      writeJsonError(res, 404, 'path_not_allowed');
      return;
    }

    const requestController = new AbortController();
    const abortOnDisconnect = () => {
      if (!res.writableEnded) {
        requestController.abort(new DOMException('Client disconnected', 'AbortError'));
      }
    };
    req.once('aborted', abortOnDisconnect);
    res.once('close', abortOnDisconnect);

    try {
      // Step 1: Probe metadata via HEAD (handles both HEAD passthrough and GET chunk planning)
      const headRes = await retryableRequest({
        label: `HEAD ${targetUrl.pathname}`,
        url: targetUrl.href,
        method: 'HEAD',
        idleTimeoutMs: headTimeoutMs,
        signal: requestController.signal,
      });

      if (method === 'HEAD') {
        const headers = copySafeResponseHeaders(headRes.headers);
        const contentLen = headRes.headers.get('content-length');
        if (contentLen) headers['content-length'] = contentLen;
        res.writeHead(headRes.status, headers);
        res.end();
        return;
      }

      // Some custom mirrors return 405/501 to HEAD; fall back to direct retryable GET.
      const headUnsupported = headRes.status === 405 || headRes.status === 501;
      if (!headUnsupported && (headRes.status < 200 || headRes.status >= 300)) {
        const headers = copySafeResponseHeaders(headRes.headers);
        res.writeHead(headRes.status, headers);
        res.end();
        return;
      }

      const contentLenHeader = headUnsupported ? null : headRes.headers.get('content-length');
      const totalSize =
        contentLenHeader && /^\d+$/u.test(contentLenHeader.trim())
          ? Number(contentLenHeader.trim())
          : -1;
      const acceptRanges = (headRes.headers.get('accept-ranges') ?? '').toLowerCase();
      const supportsByteRanges = !headUnsupported && totalSize > 0 && acceptRanges.includes('bytes');

      if (!supportsByteRanges) {
        // Fallback for non-ranged resources (e.g. small JSON manifests or HEAD-disabled mirrors)
        const forwardHeaders: Record<string, string> = {};
        if (typeof req.headers.range === 'string' && req.headers.range.trim()) {
          forwardHeaders.range = req.headers.range.trim();
        }
        const fullRes = await retryableRequest({
          label: `GET ${targetUrl.pathname}`,
          url: targetUrl.href,
          method: 'GET',
          headers: forwardHeaders,
          idleTimeoutMs: chunkIdleTimeoutMs,
          maxBytes: DEFAULT_RUNTIME_RELAY_SMALL_BODY_LIMIT * 64,
          signal: requestController.signal,
        });
        const outHeaders = copySafeResponseHeaders(fullRes.headers);
        const contentRange = fullRes.headers.get('content-range');
        if (contentRange) outHeaders['content-range'] = contentRange;
        outHeaders['content-length'] = String(fullRes.body.byteLength);
        res.writeHead(fullRes.status, outHeaders);
        res.end(fullRes.body);
        return;
      }

      // Step 2: Resolve optional client Range header
      const parsedRange = parseSingleByteRange(
        typeof req.headers.range === 'string' ? req.headers.range : undefined,
        totalSize
      );
      if (parsedRange === 'unsatisfiable') {
        res.writeHead(416, {
          'content-range': `bytes */${totalSize}`,
          'accept-ranges': 'bytes',
          'content-length': '0',
        });
        res.end();
        return;
      }

      const isPartial = parsedRange !== 'none';
      const rangeStart = isPartial ? parsedRange.start : 0;
      const rangeEnd = isPartial ? parsedRange.end : totalSize - 1;
      const responseLength = rangeEnd - rangeStart + 1;
      const headEtag = headRes.headers.get('etag');
      const strongEtag = headEtag && !headEtag.trim().startsWith('W/') ? headEtag.trim() : undefined;

      // Step 3: Partition [rangeStart, rangeEnd] into bounded Range chunks
      const chunks: Array<{ start: number; end: number; expectedLen: number }> = [];
      for (let start = rangeStart; start <= rangeEnd; start += chunkSizeBytes) {
        const end = Math.min(rangeEnd, start + chunkSizeBytes - 1);
        chunks.push({ start, end, expectedLen: end - start + 1 });
      }

      // Prefetch chunk 0 before sending headers if single-chunk or to fail cleanly before headersSent
      const fetchChunk = async (chunkIndex: number): Promise<Buffer> => {
        const chunk = chunks[chunkIndex]!;
        const isWholeFileChunk = chunk.start === 0 && chunk.end === totalSize - 1;
        const chunkHeaders: Record<string, string> = {
          range: `bytes=${chunk.start}-${chunk.end}`,
          ...(strongEtag ? { 'if-range': strongEtag } : {}),
        };

        const chunkRes = await retryableRequest({
          label: `GET ${targetUrl.pathname} [${chunk.start}-${chunk.end}]`,
          url: targetUrl.href,
          method: 'GET',
          headers: chunkHeaders,
          idleTimeoutMs: chunkIdleTimeoutMs,
          maxBytes: chunk.expectedLen,
          signal: requestController.signal,
          validate: (candidate) => {
            if (candidate.status === 206) {
              if (candidate.body.byteLength !== chunk.expectedLen) {
                return `short chunk (${candidate.body.byteLength}/${chunk.expectedLen})`;
              }
              const cr = candidate.headers.get('content-range');
              if (cr) {
                const expectedPrefix = `bytes ${chunk.start}-${chunk.end}/`;
                if (!cr.toLowerCase().startsWith(expectedPrefix)) {
                  return `unexpected content-range "${cr}"`;
                }
              }
              if (strongEtag) {
                const chunkEtag = candidate.headers.get('etag')?.trim();
                if (chunkEtag && chunkEtag !== strongEtag) {
                  return `etag drift (${chunkEtag} != ${strongEtag})`;
                }
              }
              return null;
            }
            if (
              candidate.status === 200 &&
              isWholeFileChunk &&
              candidate.body.byteLength === chunk.expectedLen
            ) {
              return null;
            }
            return `unexpected HTTP ${candidate.status} for byte range`;
          },
        });

        if (chunkRes.status !== 206 && !(chunkRes.status === 200 && isWholeFileChunk)) {
          throw new Error(
            `Upstream rejected byte range ${chunk.start}-${chunk.end} with HTTP ${chunkRes.status}`
          );
        }
        return chunkRes.body;
      };

      // Launch initial prefetch window (up to `concurrency` chunks)
      const inFlight = new Map<number, Promise<Buffer>>();
      const scheduleChunk = (idx: number) => {
        if (idx >= chunks.length || inFlight.has(idx) || requestController.signal.aborted) return;
        const promise = fetchChunk(idx);
        // Prevent unhandled rejection noise if an earlier chunk fails or client disconnects.
        promise.catch(() => undefined);
        inFlight.set(idx, promise);
      };

      const initialWindow = Math.min(concurrency, chunks.length);
      for (let i = 0; i < initialWindow; i += 1) {
        scheduleChunk(i);
      }

      // Wait for first chunk BEFORE sending headers so any immediate upstream failure surfaces cleanly
      const firstBuf = await inFlight.get(0)!;
      inFlight.delete(0);

      if (requestController.signal.aborted) return;

      const outHeaders: Record<string, string> = {
        ...copySafeResponseHeaders(headRes.headers),
        'accept-ranges': 'bytes',
        'content-length': String(responseLength),
        ...(isPartial ? { 'content-range': `bytes ${rangeStart}-${rangeEnd}/${totalSize}` } : {}),
      };
      res.writeHead(isPartial ? 206 : 200, outHeaders);

      await writeBufferWithBackpressure(res, firstBuf, requestController.signal);
      scheduleChunk(initialWindow);

      for (let i = 1; i < chunks.length; i += 1) {
        if (requestController.signal.aborted) return;
        scheduleChunk(i);
        const buf = await inFlight.get(i)!;
        inFlight.delete(i);
        scheduleChunk(i + concurrency);
        await writeBufferWithBackpressure(res, buf, requestController.signal);
      }

      if (!res.writableEnded && !res.destroyed) {
        res.end();
      }
    } catch (error) {
      const wasAborted = isAbortError(error, requestController.signal);
      requestController.abort(error);
      if (wasAborted) {
        if (!res.destroyed && !res.writableEnded) {
          res.destroy();
        }
        return;
      }
      options.onLog?.('warn', `[runtime-relay] request failed for ${targetUrl.pathname}: ${formatShortError(error)}`);
      if (!res.headersSent) {
        writeJsonError(res, 502, `Upstream runtime relay error: ${formatShortError(error)}`);
      } else if (!res.destroyed && !res.writableEnded) {
        // Headers already sent -> destroy socket so client detects incomplete transfer
        // and preserves any already-written `.part` bytes for resume.
        res.destroy(error instanceof Error ? error : new Error(String(error)));
      }
    } finally {
      req.off('aborted', abortOnDisconnect);
      res.off('close', abortOnDisconnect);
    }
  };

  const activeSockets = new Set<net.Socket>();
  const server = http.createServer((req, res) => {
    void handleRequest(req, res);
  });
  // Long-running runtime downloads can span minutes on slow links; never time out loopback requests.
  server.requestTimeout = 0;
  server.headersTimeout = 60_000;
  server.on('connection', (socket) => {
    activeSockets.add(socket);
    socket.once('close', () => activeSockets.delete(socket));
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const origin = `http://127.0.0.1:${port}`;

  return {
    origin,
    port,
    getUpstreamBaseUrl,
    setUpstreamBaseUrl: (nextBaseUrl: string) => {
      if (!isLoopbackUrl(nextBaseUrl)) {
        currentUpstream = normalizeRelayUpstreamBaseUrl(nextBaseUrl);
      }
    },
    setFallbackProxyUrl: (proxyUrl: string | undefined) => {
      fallbackProxyUrl = proxyUrl?.trim() || undefined;
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of activeSockets) {
          socket.destroy();
        }
        server.close(() => resolve());
      }),
  };
}
