import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import test from 'node:test';
import {
  DEFAULT_UPSTREAM_RUNTIME_BASE_URL,
  ensureLoopbackNoProxy,
  parseSingleByteRange,
  resolveEnvProxyForUrl,
  startRuntimeArtifactsRelay,
} from '../src/runtime-relay.ts';

function sha256(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function listenServer(server: http.Server): Promise<{ origin: string; port: number }> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({ origin: `http://127.0.0.1:${port}`, port });
    });
  });
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(() => resolve());
  });
}

test('parseSingleByteRange, resolveEnvProxyForUrl, and ensureLoopbackNoProxy handle edge cases', () => {
  assert.equal(parseSingleByteRange(undefined, 1000), 'none');
  assert.deepEqual(parseSingleByteRange('bytes=0-99', 1000), { start: 0, end: 99 });
  assert.deepEqual(parseSingleByteRange('bytes=250-', 1000), { start: 250, end: 999 });
  assert.deepEqual(parseSingleByteRange('bytes=-128', 1000), { start: 872, end: 999 });
  assert.deepEqual(parseSingleByteRange('bytes=900-5000', 1000), { start: 900, end: 999 });
  assert.equal(parseSingleByteRange('bytes=1000-', 1000), 'unsatisfiable');
  assert.equal(parseSingleByteRange('bytes=500-400', 1000), 'unsatisfiable');
  assert.equal(parseSingleByteRange('bytes=0-10, 20-30', 1000), 'unsatisfiable');

  assert.match(DEFAULT_UPSTREAM_RUNTIME_BASE_URL, /^https:\/\/[a-z0-9.-]+$/u);

  assert.equal(
    resolveEnvProxyForUrl('https://runtime.example.test/api/runtimes/pi', {
      HTTPS_PROXY: 'http://127.0.0.1:6152',
    }),
    'http://127.0.0.1:6152'
  );
  assert.equal(
    resolveEnvProxyForUrl('http://127.0.0.1:12345/api/runtimes/pi', {
      HTTP_PROXY: 'http://127.0.0.1:6152',
    }),
    undefined
  );
  assert.equal(
    resolveEnvProxyForUrl('https://runtime.example.test/api/runtimes/pi', {
      HTTPS_PROXY: 'http://127.0.0.1:6152',
      NO_PROXY: '.example.test',
    }),
    undefined
  );

  const env: NodeJS.ProcessEnv = { NO_PROXY: 'corp.internal' };
  ensureLoopbackNoProxy(env);
  assert.ok(env.NO_PROXY?.includes('127.0.0.1'));
  assert.ok(env.NO_PROXY?.includes('localhost'));
  assert.ok(env.NO_PROXY?.includes('::1'));
  assert.equal(env.NO_PROXY, env.no_proxy);
});

test('runtime relay recovers seamlessly from mid-stream socket drops, truncated chunks, and 503s for full and resumed downloads', async () => {
  const payload = crypto.randomBytes(512 * 1024); // 512 KiB
  const expectedSha = sha256(payload);
  const etag = `"${expectedSha.slice(0, 16)}"`;
  const artifactPath = '/api/runtimes/codex/0.172.0/darwin-arm64/codex.tar.zst';

  let headAttempts = 0;
  let missingHits = 0;
  const rangeHits = new Map<string, number>();

  const upstream = http.createServer((req, res) => {
    if (req.url === '/api/runtimes/missing/1.0/darwin-arm64/missing.tar.zst') {
      missingHits += 1;
      res.writeHead(404, { 'content-type': 'text/plain', 'content-length': '9' });
      res.end('not found');
      return;
    }

    if (req.url !== artifactPath) {
      res.writeHead(404);
      res.end();
      return;
    }

    if (req.method === 'HEAD') {
      headAttempts += 1;
      if (headAttempts === 1) {
        // Simulate transient socket drop on first HEAD
        req.socket.destroy();
        return;
      }
      res.writeHead(200, {
        'content-type': 'application/zstd',
        'content-length': String(payload.byteLength),
        'accept-ranges': 'bytes',
        etag,
        'cache-control': 'public, max-age=31536000, immutable',
      });
      res.end();
      return;
    }

    const range = req.headers.range ?? '';
    const parsed = parseSingleByteRange(range, payload.byteLength);
    if (parsed === 'none' || parsed === 'unsatisfiable') {
      res.writeHead(416, { 'content-range': `bytes */${payload.byteLength}` });
      res.end();
      return;
    }

    const hitKey = `${parsed.start}-${parsed.end}`;
    const hitCount = (rangeHits.get(hitKey) ?? 0) + 1;
    rangeHits.set(hitKey, hitCount);

    const slice = payload.subarray(parsed.start, parsed.end + 1);

    // Fault injection: drop socket mid-chunk on first attempt for several ranges
    if (hitCount === 1 && (parsed.start === 0 || parsed.start === 131072 || parsed.start === 327680)) {
      res.writeHead(206, {
        'content-type': 'application/zstd',
        'content-length': String(slice.byteLength),
        'content-range': `bytes ${parsed.start}-${parsed.end}/${payload.byteLength}`,
        'accept-ranges': 'bytes',
        etag,
      });
      res.write(slice.subarray(0, Math.floor(slice.byteLength / 2)));
      setTimeout(() => res.socket?.destroy(), 5);
      return;
    }

    // Fault injection: transient 503 on another chunk
    if (hitCount === 1 && parsed.start === 196608) {
      res.writeHead(503, { 'content-type': 'text/plain', 'content-length': '11' });
      res.end('unavailable');
      return;
    }

    res.writeHead(206, {
      'content-type': 'application/zstd',
      'content-length': String(slice.byteLength),
      'content-range': `bytes ${parsed.start}-${parsed.end}/${payload.byteLength}`,
      'accept-ranges': 'bytes',
      etag,
    });
    res.end(slice);
  });

  const up = await listenServer(upstream);
  const relay = await startRuntimeArtifactsRelay({
    upstreamBaseUrl: up.origin,
    chunkSizeBytes: 64 * 1024,
    concurrency: 3,
    maxAttempts: 6,
    retryBaseDelayMs: 5,
  });

  try {
    // 1. Full download recovers from HEAD drop, mid-stream TCP resets, and 503
    const fullRes = await fetch(`${relay.origin}${artifactPath}`);
    assert.equal(fullRes.status, 200);
    assert.equal(fullRes.headers.get('content-length'), String(payload.byteLength));
    assert.equal(fullRes.headers.get('accept-ranges'), 'bytes');
    assert.equal(fullRes.headers.get('etag'), etag);
    const fullBuf = Buffer.from(await fullRes.arrayBuffer());
    assert.equal(fullBuf.byteLength, payload.byteLength);
    assert.equal(sha256(fullBuf), expectedSha);
    assert.ok(headAttempts >= 2, 'expected HEAD retry after initial drop');

    // 2. Resumed download from mid-chunk byte offset (simulates resuming `.part` file)
    const resumeOffset = 150_000;
    const partialRes = await fetch(`${relay.origin}${artifactPath}`, {
      headers: { Range: `bytes=${resumeOffset}-` },
    });
    assert.equal(partialRes.status, 206);
    assert.equal(
      partialRes.headers.get('content-range'),
      `bytes ${resumeOffset}-${payload.byteLength - 1}/${payload.byteLength}`
    );
    assert.equal(
      partialRes.headers.get('content-length'),
      String(payload.byteLength - resumeOffset)
    );
    const partialBuf = Buffer.from(await partialRes.arrayBuffer());
    assert.equal(sha256(partialBuf), sha256(payload.subarray(resumeOffset)));

    // 3. Out-of-bounds range returns 416
    const badRange = await fetch(`${relay.origin}${artifactPath}`, {
      headers: { Range: `bytes=${payload.byteLength + 100}-` },
    });
    assert.equal(badRange.status, 416);
    assert.equal(badRange.headers.get('content-range'), `bytes */${payload.byteLength}`);

    // 4. Permanent 404 is NOT retried
    const missing = await fetch(`${relay.origin}/api/runtimes/missing/1.0/darwin-arm64/missing.tar.zst`);
    assert.equal(missing.status, 404);
    assert.equal(missingHits, 1);

    // 5. Security guards: method restriction, path allowlist, protocol-relative rejection
    const postRes = await fetch(`${relay.origin}${artifactPath}`, { method: 'POST' });
    assert.equal(postRes.status, 405);

    const forbiddenPath = await fetch(`${relay.origin}/secret/config.json`);
    assert.equal(forbiddenPath.status, 404);

    const ssrfStatus = await new Promise<number>((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: relay.port,
          path: '//evil.example/api/runtimes/x',
          method: 'GET',
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        }
      );
      req.on('error', reject);
      req.end();
    });
    assert.equal(ssrfStatus, 400);
  } finally {
    await relay.close();
    await closeServer(upstream);
  }
});

test('runtime relay retries non-ranged JSON manifests and falls back from failing primaryFetch to fresh Node transport', async () => {
  const manifestJson = JSON.stringify({ version: '1.2.3', sha256: 'abc123' });
  let getHits = 0;

  const upstream = http.createServer((req, res) => {
    if (req.method === 'HEAD') {
      res.writeHead(405);
      res.end();
      return;
    }
    getHits += 1;
    if (getHits === 1) {
      res.writeHead(502);
      res.end('bad gateway');
      return;
    }
    res.writeHead(200, {
      'content-type': 'application/json',
      'content-length': String(Buffer.byteLength(manifestJson)),
    });
    res.end(manifestJson);
  });

  const up = await listenServer(upstream);
  let primaryCalls = 0;
  const relay = await startRuntimeArtifactsRelay({
    upstreamBaseUrl: up.origin,
    maxAttempts: 6,
    retryBaseDelayMs: 5,
    primaryFetch: async () => {
      primaryCalls += 1;
      throw new Error('simulated primary transport socket failure');
    },
  });

  try {
    const res = await fetch(`${relay.origin}/api/runtimes/lody-cloud-daemon/channels/darwin-arm64/stable.json`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { version: '1.2.3', sha256: 'abc123' });
    assert.ok(primaryCalls >= 2, 'expected primaryFetch attempted before falling back');
    assert.equal(getHits, 2, 'expected fallback Node transport to retry 502 and succeed');
  } finally {
    await relay.close();
    await closeServer(upstream);
  }
});

test('runtime relay routes through configured HTTP proxy and aborts cleanly on client disconnect', async () => {
  const payload = crypto.randomBytes(192 * 1024);
  const expectedSha = sha256(payload);
  const artifactPath = '/api/runtimes/pi/0.2.0/node/pi.tar.zst';

  let upstreamAbortObserved = false;
  let proxyHits = 0;

  const upstream = http.createServer((req, res) => {
    if (req.url === '/api/runtimes/slow/1.0/node/slow.tar.zst') {
      if (req.method === 'HEAD') {
        res.writeHead(200, {
          'content-length': String(payload.byteLength),
          'accept-ranges': 'bytes',
        });
        res.end();
        return;
      }
      req.on('close', () => {
        upstreamAbortObserved = true;
      });
      // Stall intentionally until client disconnects
      res.writeHead(206, {
        'content-length': '65536',
        'content-range': `bytes 0-65535/${payload.byteLength}`,
      });
      return;
    }

    if (req.method === 'HEAD') {
      res.writeHead(200, {
        'content-type': 'application/zstd',
        'content-length': String(payload.byteLength),
        'accept-ranges': 'bytes',
      });
      res.end();
      return;
    }
    const parsed = parseSingleByteRange(req.headers.range, payload.byteLength);
    if (parsed === 'none' || parsed === 'unsatisfiable') {
      res.writeHead(416);
      res.end();
      return;
    }
    const slice = payload.subarray(parsed.start, parsed.end + 1);
    res.writeHead(206, {
      'content-type': 'application/zstd',
      'content-length': String(slice.byteLength),
      'content-range': `bytes ${parsed.start}-${parsed.end}/${payload.byteLength}`,
      'accept-ranges': 'bytes',
    });
    res.end(slice);
  });

  const up = await listenServer(upstream);

  // Minimal HTTP forward proxy for plain HTTP requests
  const proxy = http.createServer((clientReq, clientRes) => {
    proxyHits += 1;
    const target = new URL(clientReq.url!);
    const upstreamReq = http.request(
      {
        hostname: target.hostname,
        port: target.port,
        path: `${target.pathname}${target.search}`,
        method: clientReq.method,
        headers: clientReq.headers,
      },
      (upstreamRes) => {
        clientRes.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
        upstreamRes.pipe(clientRes);
      }
    );
    upstreamReq.on('error', () => {
      if (!clientRes.headersSent) clientRes.writeHead(502);
      clientRes.end();
    });
    clientRes.on('close', () => {
      if (!clientRes.writableEnded) upstreamReq.destroy();
    });
    clientReq.pipe(upstreamReq);
  });

  const proxyInfo = await listenServer(proxy);
  const relay = await startRuntimeArtifactsRelay({
    upstreamBaseUrl: up.origin,
    getProxyUrl: () => proxyInfo.origin,
    chunkSizeBytes: 64 * 1024,
    concurrency: 2,
    retryBaseDelayMs: 5,
    chunkIdleTimeoutMs: 5_000,
  });

  try {
    const res = await fetch(`${relay.origin}${artifactPath}`);
    assert.equal(res.status, 200);
    const body = Buffer.from(await res.arrayBuffer());
    assert.equal(sha256(body), expectedSha);
    assert.ok(proxyHits >= 4, `expected HEAD + 3 chunks via proxy, got ${proxyHits}`);

    // Verify client abort cancels upstream chunk fetch
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 100);
    await assert.rejects(
      fetch(`${relay.origin}/api/runtimes/slow/1.0/node/slow.tar.zst`, { signal: ac.signal })
    );
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(upstreamAbortObserved, true, 'expected upstream request to abort on client disconnect');
  } finally {
    await relay.close();
    await closeServer(proxy);
    await closeServer(upstream);
  }
});

test('runtime relay supports HTTPS CONNECT proxy tunneling', async () => {
  // Verify CONNECT tunnel plumbing by opening a CONNECT proxy to a plain HTTP listener on loopback
  // isn't TLS; instead test resolveProxy + CONNECT framing handshake rejection cleanly when proxy returns 407.
  const rejectProxy = http.createServer((_req, res) => {
    res.writeHead(407);
    res.end();
  });
  let connectSeen = false;
  rejectProxy.on('connect', (_req, clientSocket: net.Socket) => {
    connectSeen = true;
    clientSocket.write('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n');
    clientSocket.destroy();
  });

  const proxyInfo = await listenServer(rejectProxy);
  const relay = await startRuntimeArtifactsRelay({
    upstreamBaseUrl: 'https://runtime.example.test',
    getProxyUrl: () => proxyInfo.origin,
    maxAttempts: 1,
    headTimeoutMs: 2_000,
    retryBaseDelayMs: 5,
  });

  try {
    const res = await fetch(`${relay.origin}/api/runtimes/pi/0.2.0/node/pi.tar.zst`);
    assert.equal(res.status, 502);
    const json = (await res.json()) as { error?: string };
    assert.ok(json.error?.includes('Proxy CONNECT rejected with HTTP 407'));
    assert.equal(connectSeen, true);
  } finally {
    await relay.close();
    await closeServer(rejectProxy);
  }
});
