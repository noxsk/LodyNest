import fs from 'node:fs';
import http from 'node:http';
import http2 from 'node:http2';
import net from 'node:net';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import { generateAppleMobileConfig, type CaFingerprint } from '../../pki/src/index.ts';
import { renderRuntimeEnvScript } from '../../runtime-env-shim/src/index.ts';
import { renderBootstrapHtml } from './bootstrap-page.ts';
import type { ServerConfig } from './config.ts';
import {
  classifyRoute,
  disambiguateConvexPostTarget,
  requiresBodyDisambiguation,
  type RouteTarget,
} from './router.ts';
import type { ManagedProcessStatus } from './runtimes.ts';

export type NodeHttpRequestHandler = (
  req: http.IncomingMessage,
  res: http.ServerResponse
) => Promise<void> | void;

export interface GatewayUpstreams {
  convexRpcPort: number;
  convexHttpPort: number;
  streamsPort: number;
  irohRelayPort?: number;
  webDistDir?: string;
}

export interface StartGatewayOptions {
  config: ServerConfig;
  caCertPem: string;
  leafKeyPem: string;
  fullchainPem: string;
  caFingerprint: CaFingerprint;
  bootstrapUri: string;
  listenHost?: string;
  listenPort?: number;
  upstreams?: Partial<GatewayUpstreams>;
  /** Optional in-process handler for `/ds/*` (e.g. `@lodynest/streams-gateway`). Falls back to HTTP proxy on `streamsPort`. */
  streamsHandler?: NodeHttpRequestHandler;
  /** Optional in-process handler for Blob/Attachment routes (e.g. `@lodynest/blob-edge`). */
  blobEdgeHandler?: NodeHttpRequestHandler;
  /** Optional in-process HTTP handler for `/preview-proxy/*` (e.g. `@lodynest/tailscale-bridge`). */
  previewProxyHandler?: NodeHttpRequestHandler;
  /** Optional WebSocket upgrade handler for `/preview-proxy/*`. */
  previewProxyUpgrade?: (req: http.IncomingMessage, socket: Duplex, head: Buffer) => boolean;
  getRuntimeStatuses?: () => ManagedProcessStatus[];
}

export interface RunningGateway {
  server: http2.Http2SecureServer;
  host: string;
  port: number;
  origin: string;
  /** Hot-swaps the Leaf TLS certificate/key without restarting listeners or dropping the Root CA pin. */
  updateTlsContext(input: { leafKeyPem: string; fullchainPem: string }): void;
  close(): Promise<void>;
}

const MIME_BY_EXT: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
};

const MAX_DISAMBIGUATION_BODY_BYTES = 2 * 1024 * 1024;

function readBufferedBody(req: http.IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        reject(new Error('Request body exceeds limit'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function writeJson(res: http.ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function buildWebCspHeader(): string {
  return [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "worker-src 'self' blob:",
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self' data:",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "connect-src 'self' wss: blob:",
  ].join('; ');
}

const HTTP2_FORBIDDEN_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-connection',
  'transfer-encoding',
  'upgrade',
]);

function copyUpstreamRequestHeaders(req: http.IncomingMessage): http.OutgoingHttpHeaders {
  const headers: http.OutgoingHttpHeaders = {};
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    if (key.startsWith(':')) continue;
    if (HTTP2_FORBIDDEN_HEADERS.has(key.toLowerCase())) continue;
    headers[key] = value;
  }
  if (!headers.host) {
    const authority = req.headers[':authority'];
    if (typeof authority === 'string' && authority.length > 0) {
      headers.host = authority;
    }
  }
  return headers;
}

function sanitizeResponseHeaders(
  req: http.IncomingMessage,
  rawHeaders: http.IncomingHttpHeaders
): http.OutgoingHttpHeaders {
  const isHttp2 = req.httpVersionMajor >= 2;
  const headers: http.OutgoingHttpHeaders = {};
  for (const [key, value] of Object.entries(rawHeaders)) {
    if (value === undefined) continue;
    if (isHttp2 && HTTP2_FORBIDDEN_HEADERS.has(key.toLowerCase())) continue;
    headers[key] = value;
  }
  return headers;
}

function proxyHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  targetPort: number,
  prebufferedBody?: Buffer
): void {
  const headers = copyUpstreamRequestHeaders(req);
  if (prebufferedBody !== undefined) {
    headers['content-length'] = String(prebufferedBody.length);
  }
  headers['x-forwarded-proto'] = 'https';
  if (typeof headers.host === 'string' && headers.host.trim().length > 0) {
    const cleanHost = headers.host.trim();
    headers['x-forwarded-host'] = cleanHost;
    headers['x-lodynest-origin'] = `https://${cleanHost}`;
  }
  if (req.socket?.remoteAddress) {
    headers['x-forwarded-for'] = req.socket.remoteAddress;
  }

  const upstream = http.request(
    {
      hostname: '127.0.0.1',
      port: targetPort,
      path: req.url,
      method: req.method,
      headers,
    },
    (upstreamRes) => {
      res.writeHead(
        upstreamRes.statusCode ?? 502,
        sanitizeResponseHeaders(req, upstreamRes.headers)
      );
      upstreamRes.pipe(res);
    }
  );

  upstream.on('error', (err) => {
    if (!res.headersSent) {
      writeJson(res, 502, {
        error: 'upstream_unavailable',
        detail: err.message,
      });
    } else {
      res.end();
    }
  });

  if (prebufferedBody !== undefined) {
    upstream.end(prebufferedBody);
  } else {
    req.pipe(upstream);
  }
}

function proxyUpgradeSocket(
  req: http.IncomingMessage,
  clientSocket: Duplex,
  head: Buffer,
  targetPort: number
): void {
  const upstreamSocket = net.connect(targetPort, '127.0.0.1', () => {
    const rawHeaders: string[] = [];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      rawHeaders.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
    }
    const requestHead =
      `${req.method ?? 'GET'} ${req.url ?? '/'} HTTP/${req.httpVersion}\r\n` +
      `${rawHeaders.join('\r\n')}\r\n\r\n`;
    upstreamSocket.write(requestHead);
    if (head.length > 0) {
      upstreamSocket.write(head);
    }
    upstreamSocket.pipe(clientSocket);
    clientSocket.pipe(upstreamSocket);
  });

  const cleanup = () => {
    clientSocket.destroy();
    upstreamSocket.destroy();
  };
  upstreamSocket.on('error', cleanup);
  clientSocket.on('error', cleanup);
}

function serveWebSpa(
  pathname: string,
  res: http.ServerResponse,
  webDistDir: string | undefined,
  bootstrapOrigin: string
): void {
  if (!webDistDir || !fs.existsSync(path.join(webDistDir, 'index.html'))) {
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8" /><title>LodyNest Server</title></head>
<body style="font-family:system-ui,sans-serif;padding:40px;max-width:640px;margin:auto;">
  <h1>LodyNest Gateway Active</h1>
  <p>Single-origin HTTPS gateway is running at <code>${bootstrapOrigin}</code>.</p>
  <p>Web SPA bundle has not been built yet (M1 deliverable). Visit <a href="/bootstrap">/bootstrap</a> to install the Root CA or connect CLI devices.</p>
</body></html>`;
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': buildWebCspHeader(),
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(html);
    return;
  }

  const safeRel = path.normalize(pathname).replace(/^(\.\.[/\\])+/, '');
  const candidate = path.join(webDistDir, safeRel === '/' ? 'index.html' : safeRel);
  const resolved = path.resolve(candidate);
  const rootResolved = path.resolve(webDistDir);

  let filePath = path.join(rootResolved, 'index.html');
  if (
    resolved.startsWith(rootResolved + path.sep) &&
    fs.existsSync(resolved) &&
    fs.statSync(resolved).isFile()
  ) {
    filePath = resolved;
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_BY_EXT[ext] ?? 'application/octet-stream';
  const headers: http.OutgoingHttpHeaders = {
    'Content-Type': contentType,
    'X-Content-Type-Options': 'nosniff',
  };
  if (ext === '.html') {
    headers['Content-Security-Policy'] = buildWebCspHeader();
    headers['Cache-Control'] = 'no-cache';
  }
  res.writeHead(200, headers);
  fs.createReadStream(filePath).pipe(res);
}

export async function startLodyNestGateway(options: StartGatewayOptions): Promise<RunningGateway> {
  const upstreams: GatewayUpstreams = {
    convexRpcPort: options.upstreams?.convexRpcPort ?? options.config.ports.convexRpcPort,
    convexHttpPort: options.upstreams?.convexHttpPort ?? options.config.ports.convexHttpPort,
    streamsPort: options.upstreams?.streamsPort ?? options.config.ports.streamsPort,
    irohRelayPort: options.upstreams?.irohRelayPort ?? options.config.ports.irohRelayPort,
    webDistDir: options.upstreams?.webDistDir,
  };

  const activeH2Sessions = new Set<http2.ServerHttp2Session>();
  const activeSockets = new Set<Duplex>();
  const server = http2.createSecureServer(
    {
      key: options.leafKeyPem,
      cert: options.fullchainPem,
      minVersion: 'TLSv1.2',
      allowHTTP1: true,
      settings: {
        // Single-origin Lody Web opens 8-15+ simultaneous SSE streams (presence,
        // meta, workspace flock, shortcuts, RPC, per-machine flocks). HTTP/2
        // multiplexing eliminates Chromium/Safari/Firefox's 6-connection HTTP/1.1 cap.
        maxConcurrentStreams: 256,
      },
    },
    (req, res) => {
      void handleRequest(req as unknown as http.IncomingMessage, res as unknown as http.ServerResponse);
    }
  );
  const trackSocket = (socket: Duplex) => {
    activeSockets.add(socket);
    socket.once('close', () => activeSockets.delete(socket));
  };
  server.on('connection', trackSocket);
  server.on('secureConnection', trackSocket);
  server.on('session', (session) => {
    activeH2Sessions.add(session);
    session.once('close', () => activeH2Sessions.delete(session));
  });

  async function handleRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): Promise<void> {
    const method = (req.method ?? 'GET').toUpperCase();
    const parsedUrl = new URL(req.url ?? '/', 'https://localhost');
    const pathname = parsedUrl.pathname;

    let target: RouteTarget = classifyRoute({
      method,
      pathname,
      irohEnabled: options.config.irohEnabled,
    });
    let bufferedBody: Buffer | undefined;

    if (requiresBodyDisambiguation(method, pathname)) {
      try {
        bufferedBody = await readBufferedBody(req, MAX_DISAMBIGUATION_BODY_BYTES);
      } catch (err) {
        writeJson(res, 413, { error: 'payload_too_large', detail: String(err) });
        return;
      }
      target = disambiguateConvexPostTarget(bufferedBody.toString('utf8'));
    }

    switch (target) {
      case 'builtin:healthz':
        writeJson(res, 200, {
          status: 'ok',
          service: 'lodynest',
          name: options.config.name,
          publicOrigin: options.config.publicOrigin,
          ...(options.config.tailscaleOrigin
            ? { tailscaleOrigin: options.config.tailscaleOrigin }
            : {}),
          caFingerprint: options.caFingerprint.humanCode,
          runtimes: options.getRuntimeStatuses ? options.getRuntimeStatuses() : [],
        });
        return;

      case 'builtin:time':
        writeJson(res, 200, { serverTime: Date.now() });
        return;

      case 'builtin:runtime-env': {
        const script = renderRuntimeEnvScript({
          loroStreamsWsEnabled: options.config.loroStreamsWsEnabled,
          loroStreamsRpcLiveMode: options.config.loroStreamsWsEnabled ? 'ws' : 'sse',
        });
        res.writeHead(200, {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(script);
        return;
      }

      case 'builtin:bootstrap':
        handleBootstrapRoute(pathname, res);
        return;

      case 'convex-rpc':
        proxyHttpRequest(req, res, upstreams.convexRpcPort, bufferedBody);
        return;

      case 'convex-http':
        proxyHttpRequest(req, res, upstreams.convexHttpPort, bufferedBody);
        return;

      case 'streams':
        if (options.streamsHandler) {
          await options.streamsHandler(req, res);
        } else {
          proxyHttpRequest(req, res, upstreams.streamsPort, bufferedBody);
        }
        return;

      case 'iroh-relay':
        proxyHttpRequest(req, res, upstreams.irohRelayPort ?? 3340, bufferedBody);
        return;

      case 'blob-edge':
        if (options.blobEdgeHandler) {
          await options.blobEdgeHandler(req, res);
        } else {
          writeJson(res, 501, {
            error: 'blob_edge_not_mounted',
            message: 'Blob/attachment storage handler is not mounted.',
          });
        }
        return;

      case 'tailscale-preview':
        if (options.previewProxyHandler) {
          await options.previewProxyHandler(req, res);
        } else {
          writeJson(res, 501, {
            error: 'tailscale_preview_not_mounted',
            message: 'Tailscale remote preview bridge is not mounted.',
          });
        }
        return;

      case 'web-spa':
        serveWebSpa(pathname, res, upstreams.webDistDir, options.config.publicOrigin);
        return;
    }
  }

  function handleBootstrapRoute(pathname: string, res: http.ServerResponse): void {
    if (pathname === '/bootstrap' || pathname === '/bootstrap/') {
      const html = renderBootstrapHtml({
        serverName: options.config.name,
        publicOrigin: options.config.publicOrigin,
        tailscaleOrigin: options.config.tailscaleOrigin,
        caFingerprint: options.caFingerprint,
        bootstrapUri: options.bootstrapUri,
      });
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(html);
      return;
    }
    if (pathname === '/bootstrap/ca.crt') {
      res.writeHead(200, {
        'Content-Type': 'application/x-x509-ca-cert',
        'Content-Disposition': 'attachment; filename="lodynest-root-ca.crt"',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(options.caCertPem);
      return;
    }
    if (pathname === '/bootstrap/ca.mobileconfig') {
      const xml = generateAppleMobileConfig({
        caCertPem: options.caCertPem,
        serverLabel: options.config.publicHost,
      });
      res.writeHead(200, {
        'Content-Type': 'application/x-apple-aspen-config',
        'Content-Disposition': 'attachment; filename="lodynest-trust.mobileconfig"',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(xml);
      return;
    }
    if (pathname === '/bootstrap/manifest.json') {
      writeJson(res, 200, {
        version: 1,
        name: options.config.name,
        publicOrigin: options.config.publicOrigin,
        ...(options.config.tailscaleOrigin
          ? { tailscaleOrigin: options.config.tailscaleOrigin }
          : {}),
        caSpkiSha256Hex: options.caFingerprint.hex,
        caSpkiHumanCode: options.caFingerprint.humanCode,
        bootstrapUri: options.bootstrapUri,
      });
      return;
    }
    writeJson(res, 404, { error: 'not_found' });
  }

  server.on('upgrade', (req, socket, head) => {
    const parsedUrl = new URL(req.url ?? '/', 'https://localhost');
    const target = classifyRoute({
      method: req.method ?? 'GET',
      pathname: parsedUrl.pathname,
      isUpgrade: true,
      irohEnabled: options.config.irohEnabled,
    });
    if (target === 'streams') {
      proxyUpgradeSocket(req, socket, head, upstreams.streamsPort);
    } else if (target === 'iroh-relay') {
      proxyUpgradeSocket(req, socket, head, upstreams.irohRelayPort ?? 3340);
    } else if (target === 'tailscale-preview' && options.previewProxyUpgrade) {
      options.previewProxyUpgrade(req, socket, head);
    } else {
      proxyUpgradeSocket(req, socket, head, upstreams.convexRpcPort);
    }
  });

  const listenHost = options.listenHost ?? options.config.listenHost;
  const listenPort = options.listenPort ?? options.config.ports.publicPort;

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(listenPort, listenHost, () => {
      server.off('error', reject);
      resolve();
    });
  });

  const bound = server.address();
  const actualPort = bound && typeof bound === 'object' ? bound.port : listenPort;
  const actualHost = bound && typeof bound === 'object' ? bound.address : listenHost;
  const displayHost = actualHost === '0.0.0.0' ? options.config.publicHost : actualHost;
  const origin =
    actualPort === 443 ? `https://${displayHost}` : `https://${displayHost}:${actualPort}`;

  return {
    server,
    host: actualHost,
    port: actualPort,
    origin,
    updateTlsContext: (next) => {
      server.setSecureContext({
        key: next.leafKeyPem,
        cert: next.fullchainPem,
        minVersion: 'TLSv1.2',
      });
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        let settled = false;
        const finish = (err?: Error) => {
          if (settled) return;
          settled = true;
          clearTimeout(fallbackTimer);
          if (err) reject(err);
          else resolve();
        };
        const fallbackTimer = setTimeout(() => finish(), 3_000);
        server.close((err) => finish(err ?? undefined));
        for (const session of activeH2Sessions) {
          try {
            session.destroy();
          } catch {
            // Ignore already-closed sessions during shutdown
          }
        }
        activeH2Sessions.clear();
        for (const socket of activeSockets) {
          try {
            socket.destroy();
          } catch {
            // Ignore already-closed sockets during shutdown
          }
        }
        activeSockets.clear();
      }),
  };
}
