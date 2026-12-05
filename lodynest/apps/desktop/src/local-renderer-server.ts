import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { renderRuntimeEnvScript } from '../../../packages/runtime-env-shim/src/index.ts';

const STATIC_MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.cjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};

const BACKEND_PATH_PREFIXES = [
  '/api',
  '/ds',
  '/bootstrap',
  '/preview-proxy',
  '/avatars',
  '/session-images',
  '/files',
  '/healthz',
  '/version',
] as const;

function isBackendPath(pathname: string): boolean {
  return BACKEND_PATH_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  );
}

function writeJson(res: http.ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(Buffer.byteLength(body)),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(body);
}

/**
 * Serves the bundled Web SPA over an ephemeral loopback origin (`http://127.0.0.1:<port>`)
 * when LodyNest Desktop has not connected to a remote Hub server yet.
 *
 * Crucially, API paths (`/api/*`, `/ds/*`, etc.) NEVER fall through to `index.html`:
 * - `GET /api/auth/get-session` returns JSON `null` so Better Auth cleanly reports
 *   unauthenticated state instead of treating HTML as a truthy session string.
 * - `GET /api/time` returns `{ serverTime }` so client clock calibration does not error.
 * - All other backend paths return structured JSON `404`, and WebSocket upgrades close cleanly.
 */
export async function startLocalRendererServer(
  webDistDir: string
): Promise<{ origin: string; close: () => Promise<void> }> {
  const resolvedRoot = path.resolve(webDistDir);
  const indexHtmlPath = path.join(resolvedRoot, 'index.html');
  let boundOrigin = 'http://127.0.0.1';

  const server = http.createServer((req, res) => {
    const method = (req.method ?? 'GET').toUpperCase();
    const rawPath = (req.url ?? '/').split('?')[0] || '/';
    let urlPath: string;
    try {
      urlPath = decodeURIComponent(rawPath);
    } catch {
      writeJson(res, 400, { error: 'bad_request', message: 'Malformed request path.' });
      return;
    }

    if (urlPath === '/runtime-env.js' && (method === 'GET' || method === 'HEAD')) {
      const script = renderRuntimeEnvScript({
        origin: boundOrigin,
        loroStreamsWsEnabled: false,
      });
      res.writeHead(200, {
        'content-type': 'application/javascript; charset=utf-8',
        'cache-control': 'no-store',
      });
      res.end(method === 'HEAD' ? undefined : script);
      return;
    }

    if (urlPath === '/api/auth/get-session' && (method === 'GET' || method === 'HEAD')) {
      if (method === 'HEAD') {
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        });
        res.end();
        return;
      }
      writeJson(res, 200, null);
      return;
    }

    if (urlPath === '/api/time' && (method === 'GET' || method === 'HEAD')) {
      if (method === 'HEAD') {
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        });
        res.end();
        return;
      }
      writeJson(res, 200, { serverTime: Date.now() });
      return;
    }

    if (isBackendPath(urlPath)) {
      writeJson(res, 404, {
        error: 'no_server_connected',
        message: 'Connect a LodyNest server to use cloud endpoints.',
      });
      return;
    }

    if (method !== 'GET' && method !== 'HEAD') {
      writeJson(res, 405, { error: 'method_not_allowed' });
      return;
    }

    const relativePath = urlPath.replace(/^\/+/, '');
    const candidatePath = path.resolve(resolvedRoot, relativePath);
    const isInsideRoot =
      candidatePath === resolvedRoot || candidatePath.startsWith(`${resolvedRoot}${path.sep}`);

    if (isInsideRoot && relativePath.length > 0 && fs.existsSync(candidatePath)) {
      const stat = fs.statSync(candidatePath);
      if (stat.isFile()) {
        const ext = path.extname(candidatePath).toLowerCase();
        res.writeHead(200, {
          'content-type': STATIC_MIME_TYPES[ext] ?? 'application/octet-stream',
          'cache-control': relativePath.startsWith('assets/')
            ? 'public, max-age=31536000, immutable'
            : 'no-cache',
        });
        if (method === 'HEAD') {
          res.end();
        } else {
          fs.createReadStream(candidatePath).pipe(res);
        }
        return;
      }
    }

    // SPA fallback for client-side routes (e.g. `/login`)
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-cache',
    });
    if (method === 'HEAD') {
      res.end();
    } else {
      fs.createReadStream(indexHtmlPath).pipe(res);
    }
  });

  server.on('upgrade', (_req, socket) => {
    socket.write(
      'HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'
    );
    socket.destroy();
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  boundOrigin = `http://127.0.0.1:${port}`;

  return {
    origin: boundOrigin,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}
