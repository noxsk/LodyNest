import crypto from 'node:crypto';
import http from 'node:http';
import type net from 'node:net';

export interface LoopbackWorkspaceEntry {
  id: string;
  name: string;
  slug: string;
  role: string;
  originKind: 'local' | 'own-remote' | 'shared-with-me';
  hostDeviceId: string;
  hostDeviceName: string;
  cliOnline: boolean;
  replicaAvailable: boolean;
}

export interface MeshLoopbackController {
  getMeshSnapshot(): Promise<Record<string, unknown>>;
  listUnifiedWorkspaces(): Promise<LoopbackWorkspaceEntry[]>;
  listSessions(hostDeviceId: string, workspaceId: string): Promise<unknown>;
  readSessionHistory(hostDeviceId: string, workspaceId: string, sessionId: string): Promise<unknown>;
  sendSessionMessage(input: {
    hostDeviceId: string;
    workspaceId: string;
    sessionId: string;
    text: string;
    requestId?: string;
  }): Promise<unknown>;
}

/**
 * Strictly loopback (`127.0.0.1:0` ephemeral port + per-boot CSPRNG bearer
 * token) HTTP bridge used by Desktop's `MeshPlatformProvider` (`syncMode: 'dual'`)
 * to dynamically mount remote own-device workspaces & shared teammate sessions
 * alongside the existing local workspace without switching Profiles or restarting.
 */
const MAX_LOOPBACK_BODY_BYTES = 2 * 1024 * 1024; // 2 MiB

export class MeshLoopbackAdapter {
  private readonly controller: MeshLoopbackController;
  private readonly token: string;
  private server: http.Server | null = null;
  private readonly activeSockets = new Set<net.Socket>();
  private port = 0;

  constructor(controller: MeshLoopbackController) {
    this.controller = controller;
    this.token = crypto.randomBytes(24).toString('hex');
  }

  get bearerToken(): string {
    return this.token;
  }

  get origin(): string | null {
    return this.port > 0 ? `http://127.0.0.1:${this.port}` : null;
  }

  async start(): Promise<{ origin: string; token: string }> {
    if (this.server && this.port > 0) {
      return { origin: `http://127.0.0.1:${this.port}`, token: this.token };
    }
    const server = http.createServer((req, res) => {
      void this.handleRequest(req, res).catch((err) => {
        if (!res.headersSent) {
          this.sendJson(res, 500, {
            error: 'loopback_internal_error',
            message: err instanceof Error ? err.message : String(err),
          });
        }
      });
    });

    server.on('connection', (sock) => {
      this.activeSockets.add(sock);
      sock.once('close', () => this.activeSockets.delete(sock));
    });

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject);
        const addr = server.address() as net.AddressInfo;
        this.port = addr.port;
        resolve();
      });
    });

    this.server = server;
    return { origin: `http://127.0.0.1:${this.port}`, token: this.token };
  }

  async stop(): Promise<void> {
    if (!this.server) return;
    const srv = this.server;
    this.server = null;
    this.port = 0;
    for (const sock of this.activeSockets) {
      sock.destroy();
    }
    this.activeSockets.clear();
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }

  private sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
    const body = JSON.stringify(payload);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'no-store',
    });
    res.end(body);
  }

  private readJson(req: http.IncomingMessage): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let total = 0;
      req.on('data', (c: Buffer) => {
        total += c.length;
        if (total > MAX_LOOPBACK_BODY_BYTES) {
          req.destroy();
          reject(new Error('Loopback request body exceeds limit'));
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => {
        try {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve(text ? (JSON.parse(text) as Record<string, unknown>) : {});
        } catch {
          reject(new Error('Invalid JSON'));
        }
      });
      req.on('error', reject);
    });
  }

  private verifyBearerToken(authHeader: string | undefined): boolean {
    if (typeof authHeader !== 'string') return false;
    const expected = Buffer.from(`Bearer ${this.token}`, 'utf8');
    const actual = Buffer.from(authHeader, 'utf8');
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  }

  private isValidLoopbackHostAndOrigin(req: http.IncomingMessage): boolean {
    const host = String(req.headers.host ?? '').toLowerCase();
    const allowedHosts = new Set([`127.0.0.1:${this.port}`, `localhost:${this.port}`]);
    if (host && !allowedHosts.has(host)) return false;

    const origin = req.headers.origin;
    if (typeof origin === 'string' && origin.length > 0 && origin !== 'null') {
      try {
        const parsed = new URL(origin);
        const h = parsed.hostname.toLowerCase();
        if (
          parsed.protocol !== 'file:' &&
          parsed.protocol !== 'app:' &&
          h !== '127.0.0.1' &&
          h !== 'localhost' &&
          h !== '::1'
        ) {
          return false;
        }
      } catch {
        return false;
      }
    }
    return true;
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!this.isValidLoopbackHostAndOrigin(req)) {
      this.sendJson(res, 403, { error: 'forbidden_loopback_origin' });
      return;
    }
    if (!this.verifyBearerToken(req.headers.authorization)) {
      this.sendJson(res, 401, { error: 'unauthorized_loopback' });
      return;
    }

    const method = (req.method ?? 'GET').toUpperCase();
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');

    if (method === 'GET' && url.pathname === '/v1/snapshot') {
      this.sendJson(res, 200, await this.controller.getMeshSnapshot());
      return;
    }
    if (method === 'GET' && url.pathname === '/v1/workspaces') {
      const workspaces = await this.controller.listUnifiedWorkspaces();
      this.sendJson(res, 200, { workspaces });
      return;
    }
    if (method === 'GET' && url.pathname === '/v1/sessions') {
      const hostDeviceId = url.searchParams.get('hostDeviceId') ?? '';
      const workspaceId = url.searchParams.get('workspaceId') ?? '';
      this.sendJson(res, 200, await this.controller.listSessions(hostDeviceId, workspaceId));
      return;
    }
    if (method === 'GET' && url.pathname === '/v1/history') {
      const hostDeviceId = url.searchParams.get('hostDeviceId') ?? '';
      const workspaceId = url.searchParams.get('workspaceId') ?? '';
      const sessionId = url.searchParams.get('sessionId') ?? '';
      this.sendJson(
        res,
        200,
        await this.controller.readSessionHistory(hostDeviceId, workspaceId, sessionId)
      );
      return;
    }
    if (method === 'POST' && url.pathname === '/v1/chat') {
      const body = await this.readJson(req);
      const out = await this.controller.sendSessionMessage({
        hostDeviceId: String(body.hostDeviceId ?? ''),
        workspaceId: String(body.workspaceId ?? ''),
        sessionId: String(body.sessionId ?? ''),
        text: String(body.text ?? ''),
        ...(typeof body.requestId === 'string' ? { requestId: body.requestId } : {}),
      });
      this.sendJson(res, 200, out);
      return;
    }
    this.sendJson(res, 404, { error: 'not_found' });
  }
}
