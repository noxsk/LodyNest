import crypto from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import type { Duplex } from 'node:stream';
import { verifyEdDsaJwt } from '../../streams-gateway/src/jwt.ts';

export interface PreviewTunnelEntry {
  token: string;
  workspaceId: string;
  machineId: string;
  targetHost: string;
  targetPort: number;
  createdAt: number;
  expiresAt: number;
}

export interface TailscalePreviewProxyOptions {
  /** Ed25519 public key PEM for authenticating dynamic tunnel registration API calls. */
  jwtPublicKeyPem: string;
  /** Default TTL for registered preview tunnels (default: 4 hours). */
  defaultTtlMs?: number;
  /** Allow loopback targets (`127.0.0.1` / `::1`) for local integration testing (default: false). */
  allowLoopbackTargets?: boolean;
}

/**
 * Validates whether an IPv4 address belongs to Tailscale's CGNAT range (`100.64.0.0/10`)
 * or Tailscale IPv6 ULA (`fd7a:115c:a1e0::/48`).
 * Strictly blocks cloud metadata (`169.254.169.254`), private LANs (`10/8`, `192.168/16`),
 * and arbitrary public hosts to prevent SSRF via preview proxy.
 */
export function isAuthorizedTailscaleTargetHost(
  host: string,
  options?: { allowLoopback?: boolean }
): boolean {
  const clean = host.trim().toLowerCase();
  if (options?.allowLoopback && (clean === '127.0.0.1' || clean === '::1' || clean === 'localhost')) {
    return true;
  }

  // Tailscale IPv4 CGNAT: 100.64.0.0/10 (100.64.0.0 - 100.127.255.255)
  const ipv4Parts = clean.split('.');
  if (ipv4Parts.length === 4 && ipv4Parts.every((p) => /^\d{1,3}$/.test(p))) {
    const octets = ipv4Parts.map((p) => Number(p));
    if (octets.every((o) => o >= 0 && o <= 255)) {
      return octets[0] === 100 && octets[1]! >= 64 && octets[1]! <= 127;
    }
    return false;
  }

  // Tailscale IPv6 ULA prefix: fd7a:115c:a1e0::/48
  if (clean.startsWith('fd7a:115c:a1e0:')) {
    return true;
  }

  // Tailscale MagicDNS hostname (`*.ts.net`)
  if (/^[a-z0-9][a-z0-9.-]*\.ts\.net$/.test(clean)) {
    return true;
  }

  return false;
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

function readJsonBody(req: http.IncomingMessage, maxBytes = 64 * 1024): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        reject(new Error('Body too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>);
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

/**
 * Authenticated Tailscale remote dev-preview reverse proxy.
 * Replaces Cloudflare Quick Tunnels (`cloudflared`) by routing authenticated
 * `/preview-proxy/:machineId/:token/*` HTTP & WebSocket requests over the private
 * Tailscale mesh directly to the developer machine's local preview port.
 */
export class TailscalePreviewProxy {
  private readonly tunnels = new Map<string, PreviewTunnelEntry>();
  private readonly jwtPublicKeyPem: string;
  private readonly defaultTtlMs: number;
  private readonly allowLoopbackTargets: boolean;

  constructor(options: TailscalePreviewProxyOptions) {
    this.jwtPublicKeyPem = options.jwtPublicKeyPem;
    this.defaultTtlMs = options.defaultTtlMs ?? 4 * 3600_000;
    this.allowLoopbackTargets = options.allowLoopbackTargets ?? false;
  }

  registerTunnel(input: {
    workspaceId: string;
    machineId: string;
    targetHost: string;
    targetPort: number;
    ttlMs?: number;
  }): PreviewTunnelEntry {
    if (
      !isAuthorizedTailscaleTargetHost(input.targetHost, {
        allowLoopback: this.allowLoopbackTargets,
      })
    ) {
      throw new Error(
        `Refused preview target host "${input.targetHost}": must be a Tailscale 100.64.0.0/10, fd7a:115c:a1e0::/48, or *.ts.net address`
      );
    }
    if (!Number.isInteger(input.targetPort) || input.targetPort < 1 || input.targetPort > 65535) {
      throw new Error(`Invalid preview target port: ${input.targetPort}`);
    }

    const now = Date.now();
    const ttl = Math.max(60_000, Math.min(input.ttlMs ?? this.defaultTtlMs, 24 * 3600_000));
    const token = crypto.randomBytes(24).toString('base64url');
    const entry: PreviewTunnelEntry = {
      token,
      workspaceId: input.workspaceId,
      machineId: input.machineId,
      targetHost: input.targetHost.trim(),
      targetPort: input.targetPort,
      createdAt: now,
      expiresAt: now + ttl,
    };
    this.tunnels.set(token, entry);
    return entry;
  }

  revokeTunnel(token: string): boolean {
    return this.tunnels.delete(token);
  }

  listActiveTunnels(): PreviewTunnelEntry[] {
    const now = Date.now();
    const active: PreviewTunnelEntry[] = [];
    for (const [token, entry] of this.tunnels.entries()) {
      if (entry.expiresAt <= now) {
        this.tunnels.delete(token);
      } else {
        active.push(entry);
      }
    }
    return active;
  }

  private resolveRoute(pathname: string): {
    entry: PreviewTunnelEntry;
    upstreamPath: string;
  } | null {
    // `/preview-proxy/<machineId>/<token>[/<rest...>]`
    const match = pathname.match(/^\/preview-proxy\/([^/]+)\/([^/]+)(\/.*)?$/);
    if (!match) return null;
    const machineId = decodeURIComponent(match[1]!);
    const token = decodeURIComponent(match[2]!);
    const entry = this.tunnels.get(token);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.tunnels.delete(token);
      return null;
    }
    if (entry.machineId !== machineId) return null;
    return {
      entry,
      upstreamPath: match[3] || '/',
    };
  }

  handleHttp = async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
    const url = new URL(req.url ?? '/', 'https://localhost');
    const method = (req.method ?? 'GET').toUpperCase();

    // Control API for paired CLI daemons: POST /preview-proxy/_admin/register
    if (url.pathname === '/preview-proxy/_admin/register' && method === 'POST') {
      const authHeader = req.headers.authorization ?? '';
      const bearer = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';
      if (!bearer) {
        writeJson(res, 401, { error: 'unauthorized' });
        return;
      }
      let claims;
      try {
        claims = verifyEdDsaJwt(bearer, this.jwtPublicKeyPem);
      } catch {
        writeJson(res, 401, { error: 'invalid_token' });
        return;
      }

      let body: Record<string, unknown>;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        writeJson(res, 400, { error: 'invalid_body', detail: String(err) });
        return;
      }

      const machineId = typeof body.machineId === 'string' ? body.machineId.trim() : '';
      const targetHost = typeof body.targetHost === 'string' ? body.targetHost.trim() : '';
      const targetPort = typeof body.targetPort === 'number' ? body.targetPort : Number(body.targetPort);
      const ttlMs = typeof body.ttlMs === 'number' ? body.ttlMs : undefined;

      if (!machineId || !targetHost || !Number.isInteger(targetPort)) {
        writeJson(res, 400, { error: 'missing_tunnel_params' });
        return;
      }

      try {
        const entry = this.registerTunnel({
          workspaceId: claims.workspaceId,
          machineId,
          targetHost,
          targetPort,
          ttlMs,
        });
        writeJson(res, 200, {
          token: entry.token,
          pathPrefix: `/preview-proxy/${encodeURIComponent(entry.machineId)}/${encodeURIComponent(entry.token)}/`,
          expiresAt: entry.expiresAt,
        });
      } catch (err) {
        writeJson(res, 403, {
          error: 'forbidden_preview_target',
          message: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }

    // Control API: DELETE /preview-proxy/_admin/:token
    const deleteMatch = url.pathname.match(/^\/preview-proxy\/_admin\/([^/]+)$/);
    if (deleteMatch && method === 'DELETE') {
      const authHeader = req.headers.authorization ?? '';
      const bearer = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';
      try {
        verifyEdDsaJwt(bearer, this.jwtPublicKeyPem);
      } catch {
        writeJson(res, 401, { error: 'unauthorized' });
        return;
      }
      const deleted = this.revokeTunnel(decodeURIComponent(deleteMatch[1]!));
      writeJson(res, deleted ? 200 : 404, { revoked: deleted });
      return;
    }

    const resolved = this.resolveRoute(url.pathname);
    if (!resolved) {
      writeJson(res, 404, { error: 'preview_tunnel_not_found_or_expired' });
      return;
    }

    const { entry, upstreamPath } = resolved;
    const headers: http.OutgoingHttpHeaders = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (v === undefined || k.startsWith(':')) continue;
      if (/^(?:connection|keep-alive|proxy-connection|transfer-encoding|upgrade)$/i.test(k)) {
        continue;
      }
      headers[k] = v;
    }
    headers.host = `${entry.targetHost}:${entry.targetPort}`;
    headers['x-forwarded-proto'] = 'https';
    headers['x-lodynest-preview-machine'] = entry.machineId;

    const upstream = http.request(
      {
        hostname: entry.targetHost,
        port: entry.targetPort,
        path: `${upstreamPath}${url.search}`,
        method: req.method,
        headers,
      },
      (upstreamRes) => {
        const resHeaders: http.OutgoingHttpHeaders = {};
        const isH2 = req.httpVersionMajor >= 2;
        for (const [k, v] of Object.entries(upstreamRes.headers)) {
          if (v === undefined) continue;
          if (isH2 && /^(?:connection|keep-alive|proxy-connection|transfer-encoding|upgrade)$/i.test(k)) {
            continue;
          }
          resHeaders[k] = v;
        }
        res.writeHead(upstreamRes.statusCode ?? 502, resHeaders);
        upstreamRes.pipe(res);
      }
    );

    upstream.on('error', (err) => {
      if (!res.headersSent) {
        writeJson(res, 502, {
          error: 'preview_target_unreachable',
          detail: err.message,
        });
      } else {
        res.end();
      }
    });

    req.pipe(upstream);
  };

  handleUpgrade = (req: http.IncomingMessage, clientSocket: Duplex, head: Buffer): boolean => {
    const url = new URL(req.url ?? '/', 'https://localhost');
    const resolved = this.resolveRoute(url.pathname);
    if (!resolved) {
      clientSocket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      clientSocket.destroy();
      return false;
    }

    const { entry, upstreamPath } = resolved;
    const upstreamSocket = net.connect(entry.targetPort, entry.targetHost, () => {
      const rawHeaders: string[] = [];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const k = req.rawHeaders[i]!;
        const v = req.rawHeaders[i + 1]!;
        if (k.toLowerCase() === 'host') {
          rawHeaders.push(`Host: ${entry.targetHost}:${entry.targetPort}`);
        } else {
          rawHeaders.push(`${k}: ${v}`);
        }
      }
      const requestHead =
        `${req.method ?? 'GET'} ${upstreamPath}${url.search} HTTP/${req.httpVersion}\r\n` +
        `${rawHeaders.join('\r\n')}\r\n\r\n`;
      upstreamSocket.write(requestHead);
      if (head.length > 0) upstreamSocket.write(head);
      upstreamSocket.pipe(clientSocket);
      clientSocket.pipe(upstreamSocket);
    });

    const cleanup = () => {
      clientSocket.destroy();
      upstreamSocket.destroy();
    };
    upstreamSocket.on('error', cleanup);
    clientSocket.on('error', cleanup);
    return true;
  };
}
