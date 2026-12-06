import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import http2 from 'node:http2';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import { createBlobEdgeHandler } from '../../blob-edge/src/index.ts';
import { verifyAndExtractPinnedCa } from '../../pki/src/index.ts';
import {
  createStreamsHttpHandler,
  encodeStreamOffset,
  signEdDsaJwt,
  SqliteDurableStreamsEngine,
} from '../../streams-gateway/src/index.ts';
import {
  buildConvexBackendProcessSpec,
  classifyRoute,
  DEFAULT_CONVEX_BACKEND_TAG,
  disambiguateConvexPostTarget,
  discoverLocalNetworkEndpoints,
  ensureConvexBackendBinary,
  extractFileFromZipBuffer,
  getServerPaths,
  initServerState,
  loadServerState,
  LodyNestHostController,
  requiresBodyDisambiguation,
  resolveConvexBackendTarget,
  startLodyNestGateway,
} from '../src/index.ts';

test('single-origin router cleanly classifies all Lody paths and disambiguates /api/query & /api/action', () => {
  assert.equal(classifyRoute({ method: 'GET', pathname: '/healthz' }), 'builtin:healthz');
  assert.equal(classifyRoute({ method: 'GET', pathname: '/api/time' }), 'builtin:time');
  assert.equal(classifyRoute({ method: 'GET', pathname: '/runtime-env.js' }), 'builtin:runtime-env');
  assert.equal(classifyRoute({ method: 'GET', pathname: '/bootstrap/ca.crt' }), 'builtin:bootstrap');

  assert.equal(classifyRoute({ method: 'GET', pathname: '/ds/lody/ws1:meta' }), 'streams');
  assert.equal(classifyRoute({ method: 'GET', pathname: '/api/1.33.1/sync', isUpgrade: true }), 'convex-rpc');
  assert.equal(classifyRoute({ method: 'POST', pathname: '/api/mutation' }), 'convex-rpc');
  assert.equal(classifyRoute({ method: 'POST', pathname: '/api/auth/sign-in/email' }), 'convex-http');
  assert.equal(classifyRoute({ method: 'POST', pathname: '/api/loro-streams/token' }), 'convex-http');
  assert.equal(classifyRoute({ method: 'POST', pathname: '/api/cli/api-key/create' }), 'convex-http');
  assert.equal(classifyRoute({ method: 'POST', pathname: '/api/bug-reports/native-diagnostics' }), 'convex-http');
  assert.equal(
    classifyRoute({
      method: 'GET',
      pathname: '/e2ee/workspaces/ws1/snapshots/' + 'a'.repeat(64) + '/manifest',
    }),
    'convex-http'
  );
  assert.equal(classifyRoute({ method: 'POST', pathname: '/api/workspaces/ws1/session-files/upload' }), 'blob-edge');
  assert.equal(classifyRoute({ method: 'POST', pathname: '/api/e2ee/machine-pairing/claim' }), 'blob-edge');
  assert.equal(classifyRoute({ method: 'GET', pathname: '/my-workspace/sessions/abc' }), 'web-spa');
  assert.equal(classifyRoute({ method: 'GET', pathname: '/relay', irohEnabled: false }), 'web-spa');
  assert.equal(classifyRoute({ method: 'GET', pathname: '/relay', irohEnabled: true }), 'iroh-relay');

  // Disambiguation: CLI raw validateCliToken (no format) -> convex-http; Convex SDK (has format) -> convex-rpc
  assert.equal(requiresBodyDisambiguation('POST', '/api/query'), true);
  assert.equal(requiresBodyDisambiguation('POST', '/api/action'), true);
  assert.equal(requiresBodyDisambiguation('GET', '/api/query'), false);

  assert.equal(
    disambiguateConvexPostTarget(
      JSON.stringify({ path: 'deviceAuth:validateCliToken', args: { token: 'abc' } })
    ),
    'convex-http'
  );
  assert.equal(
    disambiguateConvexPostTarget(
      JSON.stringify({ path: 'github:associatePullRequestForCli', args: {} })
    ),
    'convex-http'
  );
  assert.equal(
    disambiguateConvexPostTarget(
      JSON.stringify({ path: 'machines:listVisibleMachines', args: {}, format: 'json' })
    ),
    'convex-rpc'
  );
  assert.equal(
    disambiguateConvexPostTarget(
      JSON.stringify({ path: 'deviceAuth:validateCliToken', args: {}, format: 'json' })
    ),
    'convex-rpc'
  );
});

function httpsRequest(options: {
  url: string;
  ca: string;
  method?: string;
  headers?: Record<string, string>;
  body?: Buffer | string;
}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const reqHeaders: Record<string, string> = { ...(options.headers ?? {}) };
    if (options.body !== undefined) {
      if (!reqHeaders['Content-Type']) reqHeaders['Content-Type'] = 'application/json';
      reqHeaders['Content-Length'] = String(
        Buffer.isBuffer(options.body) ? options.body.length : Buffer.byteLength(options.body)
      );
    }
    const req = https.request(
      options.url,
      {
        method: options.method ?? 'GET',
        ca: options.ca,
        rejectUnauthorized: true,
        headers: reqHeaders,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          })
        );
      }
    );
    req.on('error', reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

test('live single-origin HTTPS gateway serves /healthz, /api/time, /runtime-env.js, /bootstrap/* and routes /api/query cleanly', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lodynest-gw-'));

  // Mock internal Convex RPC (:3210) and Convex HTTP Actions (:3211)
  const mockConvexRpc = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ upstream: 'convex-rpc', received: JSON.parse(Buffer.concat(chunks).toString()) }));
    });
  });
  const mockConvexHttp = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ upstream: 'convex-http', valid: true, path: req.url }));
    });
  });

  await new Promise<void>((r) => mockConvexRpc.listen(0, '127.0.0.1', () => r()));
  await new Promise<void>((r) => mockConvexHttp.listen(0, '127.0.0.1', () => r()));
  const rpcPort = (mockConvexRpc.address() as { port: number }).port;
  const httpPort = (mockConvexHttp.address() as { port: number }).port;

  initServerState({
    dataDir: tmpDir,
    publicIp: '127.0.0.1',
    port: 8443,
    detectTailscale: false,
  });
  const state = loadServerState(tmpDir);
  const gateway = await startLodyNestGateway({
    config: state.config,
    caCertPem: state.caCertPem,
    leafKeyPem: state.leafKeyPem,
    fullchainPem: state.fullchainPem,
    caFingerprint: state.caFingerprint,
    bootstrapUri: state.bootstrapUri,
    listenHost: '127.0.0.1',
    listenPort: 0,
    upstreams: { convexRpcPort: rpcPort, convexHttpPort: httpPort },
  });

  try {
    const base = gateway.origin;

    const health = await httpsRequest({ url: `${base}/healthz`, ca: state.caCertPem });
    assert.equal(health.status, 200);
    assert.equal(JSON.parse(health.body).service, 'lodynest');

    const timeRes = await httpsRequest({ url: `${base}/api/time`, ca: state.caCertPem });
    assert.equal(timeRes.status, 200);
    assert.equal(typeof JSON.parse(timeRes.body).serverTime, 'number');

    const envRes = await httpsRequest({ url: `${base}/runtime-env.js`, ca: state.caCertPem });
    assert.equal(envRes.status, 200);
    assert.ok(envRes.body.includes('__LODY_RUNTIME_ENV__'));

    const caRes = await httpsRequest({ url: `${base}/bootstrap/ca.crt`, ca: state.caCertPem });
    assert.equal(caRes.status, 200);
    assert.equal(caRes.body, state.caCertPem);

    const mobileRes = await httpsRequest({
      url: `${base}/bootstrap/ca.mobileconfig`,
      ca: state.caCertPem,
    });
    assert.equal(mobileRes.status, 200);
    assert.ok(mobileRes.body.includes('com.apple.security.root'));

    // Single-origin /api/query disambiguation end-to-end:
    // 1. CLI raw validateCliToken (no format) -> must hit mockConvexHttp
    const cliValidate = await httpsRequest({
      url: `${base}/api/query`,
      ca: state.caCertPem,
      method: 'POST',
      body: JSON.stringify({ path: 'deviceAuth:validateCliToken', args: { token: 'secret' } }),
    });
    assert.equal(cliValidate.status, 200);
    assert.equal(JSON.parse(cliValidate.body).upstream, 'convex-http');

    // 2. Convex SDK query (has format: 'json') -> must hit mockConvexRpc
    const sdkQuery = await httpsRequest({
      url: `${base}/api/query`,
      ca: state.caCertPem,
      method: 'POST',
      body: JSON.stringify({ path: 'machines:listVisibleMachines', args: {}, format: 'json' }),
    });
    assert.equal(sdkQuery.status, 200);
    assert.equal(JSON.parse(sdkQuery.body).upstream, 'convex-rpc');
  } finally {
    await gateway.close();
    await new Promise<void>((r) => mockConvexRpc.close(() => r()));
    await new Promise<void>((r) => mockConvexHttp.close(() => r()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('full-stack M1 single-origin HTTPS gateway integrates TLS CA pin + Streams Gateway + Blob Edge over one port', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lodynest-fullstack-'));
  initServerState({ dataDir: tmpDir, publicIp: '127.0.0.1', port: 8443, detectTailscale: false });
  const state = loadServerState(tmpDir);

  const engine = new SqliteDurableStreamsEngine(path.join(state.paths.streamsDataDir, 'streams.sqlite'));
  const streamsHandler = createStreamsHttpHandler({
    engine,
    jwtPublicKeyPem: state.secrets.streamsJwtPublicKeyPem,
  });
  const blobEdgeHandler = createBlobEdgeHandler({
    blobsDir: state.paths.blobsDataDir,
    jwtPublicKeyPem: state.secrets.streamsJwtPublicKeyPem,
  });

  const gateway = await startLodyNestGateway({
    config: state.config,
    caCertPem: state.caCertPem,
    leafKeyPem: state.leafKeyPem,
    fullchainPem: state.fullchainPem,
    caFingerprint: state.caFingerprint,
    bootstrapUri: state.bootstrapUri,
    listenHost: '127.0.0.1',
    listenPort: 0,
    streamsHandler,
    blobEdgeHandler,
  });

  try {
    // 1. Client pins server CA over TLS using out-of-band SPKI fingerprint
    const pinned = await verifyAndExtractPinnedCa({
      url: gateway.origin,
      expectedCaFingerprint: state.caFingerprint,
    });

    // 2. Mint Ed25519 Streams & E2EE Attachment JWTs using server's private key
    const streamsJwt = signEdDsaJwt(
      { kind: 'streams', sub: 'u1', workspaceId: 'ws_demo', scope: 'e2ee' },
      state.secrets.streamsJwtPrivateKeyPem,
      { expiresInSeconds: 300 }
    ).token;
    const attachJwt = signEdDsaJwt(
      { kind: 'attachment', sub: 'u1', workspaceId: 'ws_demo', scope: 'e2ee' },
      state.secrets.streamsJwtPrivateKeyPem,
      { expiresInSeconds: 300 }
    ).token;

    // 3. Durable Streams over single-origin HTTPS with pinned CA
    const streamUrl = `${gateway.origin}/ds/lody/${encodeURIComponent('ws_demo:s:s1')}`;
    const putStream = await httpsRequest({
      url: streamUrl,
      ca: pinned.caCertPem,
      method: 'PUT',
      headers: { Authorization: `Bearer ${streamsJwt}` },
    });
    assert.equal(putStream.status, 201);

    const appendRes = await httpsRequest({
      url: streamUrl,
      ca: pinned.caCertPem,
      method: 'POST',
      headers: { Authorization: `Bearer ${streamsJwt}`, 'Content-Type': 'application/octet-stream' },
      body: Buffer.from('encrypted-frame-bytes'),
    });
    assert.equal(appendRes.status, 204);

    const rbRes = await httpsRequest({
      url: `${streamUrl}/record-boundary?offset=${encodeStreamOffset(21)}`,
      ca: pinned.caCertPem,
      headers: { Authorization: `Bearer ${streamsJwt}` },
    });
    assert.equal(rbRes.status, 200);
    assert.equal(JSON.parse(rbRes.body).boundary, true);

    // 4. E2EE Encrypted Attachment upload + download over the exact same origin & port
    const cipherBytes = Buffer.from('ciphertext-chunk-payload');
    const upRes = await httpsRequest({
      url: `${gateway.origin}/api/workspaces/ws_demo/session-encrypted-files/upload`,
      ca: pinned.caCertPem,
      method: 'POST',
      headers: {
        Authorization: `Bearer ${attachJwt}`,
        'Content-Type': 'application/octet-stream',
        'x-session-id': 's1',
        'x-file-name': 'attachment.bin',
        'x-file-mime-type': 'application/octet-stream',
        'x-file-sha256': crypto.createHash('sha256').update(cipherBytes).digest('hex'),
        'x-file-size-bytes': String(cipherBytes.length),
        'x-file-text-preview': 'false',
      },
      body: cipherBytes,
    });
    assert.equal(upRes.status, 200);
    const { file } = JSON.parse(upRes.body);

    const downRes = await httpsRequest({
      url: `${gateway.origin}/api/workspaces/ws_demo/session-encrypted-files/s1/${file.fileId}`,
      ca: pinned.caCertPem,
      headers: { Authorization: `Bearer ${attachJwt}` },
    });
    assert.equal(downRes.status, 200);
    assert.equal(downRes.body, cipherBytes.toString('utf8'));
  } finally {
    await gateway.close();
    engine.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('single-origin gateway multiplexes >6 concurrent HTTP/2 SSE streams while supporting HTTP/1.1 WebSocket upgrades and valid Convex specs', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lodynest-h2-'));
  initServerState({ dataDir: tmpDir, publicIp: '127.0.0.1', port: 8443, detectTailscale: false });
  const state = loadServerState(tmpDir);

  // Verify Convex backend target & process spec invariants
  assert.equal(state.secrets.convexInstanceName, 'lodynest');
  const convexTarget = resolveConvexBackendTarget('darwin', 'arm64');
  assert.ok(convexTarget);
  assert.ok(
    convexTarget.downloadUrl.includes(`convex-backend/releases/download/${DEFAULT_CONVEX_BACKEND_TAG}/`)
  );
  const winTarget = resolveConvexBackendTarget('win32', 'x64');
  assert.ok(winTarget);
  assert.equal(winTarget.binaryFileName, 'convex-local-backend.exe');
  assert.ok(winTarget.assetName.includes('x86_64-pc-windows-msvc.zip'));
  const convexSpec = buildConvexBackendProcessSpec({
    binaryPath: '/usr/local/bin/convex-local-backend',
    paths: state.paths,
    config: state.config,
    secrets: state.secrets,
  });
  assert.ok(convexSpec.args.includes('--instance-name'));
  assert.ok(convexSpec.args.includes('lodynest'));
  assert.ok(convexSpec.args.includes('--convex-origin'));
  assert.ok(convexSpec.args.includes('--convex-site'));
  assert.ok(convexSpec.args.includes('--disable-beacon'));

  // Mock upstream Convex RPC supporting WebSocket upgrade
  let sawWsUpgrade = false;
  const mockConvexRpc = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'keep-alive' });
    res.end(JSON.stringify({ ok: true }));
  });
  mockConvexRpc.on('upgrade', (_req, socket) => {
    sawWsUpgrade = true;
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
    socket.end();
  });
  await new Promise<void>((r) => mockConvexRpc.listen(0, '127.0.0.1', () => r()));
  const rpcPort = (mockConvexRpc.address() as { port: number }).port;

  const engine = new SqliteDurableStreamsEngine(':memory:');
  const streamsHandler = createStreamsHttpHandler({
    engine,
    jwtPublicKeyPem: state.secrets.streamsJwtPublicKeyPem,
  });
  const gateway = await startLodyNestGateway({
    config: state.config,
    caCertPem: state.caCertPem,
    leafKeyPem: state.leafKeyPem,
    fullchainPem: state.fullchainPem,
    caFingerprint: state.caFingerprint,
    bootstrapUri: state.bootstrapUri,
    listenHost: '127.0.0.1',
    listenPort: 0,
    upstreams: { convexRpcPort: rpcPort },
    streamsHandler,
  });

  const h2Client = http2.connect(gateway.origin, { ca: state.caCertPem });
  try {
    const streamsJwt = signEdDsaJwt(
      { kind: 'streams', sub: 'u1', workspaceId: 'ws_h2', scope: 'ordinary' },
      state.secrets.streamsJwtPrivateKeyPem,
      { expiresInSeconds: 300 }
    ).token;

    // 1. Open 10 simultaneous HTTP/2 ephemeral SSE streams over ONE connection (proves >6 HTTP/1.1 cap lifted)
    const openH2Sse = (idx: number) =>
      new Promise<{ status: number; firstChunk: string }>((resolve, reject) => {
        const req = h2Client.request({
          ':method': 'GET',
          ':path': `/ds/lody/${encodeURIComponent(`ws_h2:room-${idx}`)}?ephemeral=presence&live=sse`,
          authorization: `Bearer ${streamsJwt}`,
        });
        let status = 0;
        let buf = '';
        req.on('response', (hdrs) => {
          status = Number(hdrs[':status'] ?? 0);
        });
        req.on('data', (chunk: Buffer) => {
          buf += chunk.toString('utf8');
          if (buf.includes('event: bootstrap\n')) {
            req.close();
            resolve({ status, firstChunk: buf });
          }
        });
        req.on('error', reject);
        req.end();
      });

    const sseResults = await Promise.all(Array.from({ length: 10 }, (_, i) => openH2Sse(i)));
    for (const r of sseResults) {
      assert.equal(r.status, 200);
      assert.ok(r.firstChunk.includes('event: bootstrap\n'));
    }

    // 2. Proxy over HTTP/2 strips upstream HTTP/1.1 `Connection: keep-alive` cleanly
    const proxiedH2 = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = h2Client.request({ ':method': 'GET', ':path': '/version' });
      let status = 0;
      let body = '';
      req.on('response', (hdrs) => {
        status = Number(hdrs[':status'] ?? 0);
      });
      req.on('data', (c: Buffer) => {
        body += c.toString('utf8');
      });
      req.on('end', () => resolve({ status, body }));
      req.on('error', reject);
      req.end();
    });
    assert.equal(proxiedH2.status, 200);
    assert.deepEqual(JSON.parse(proxiedH2.body), { ok: true });

    // 3. HTTP/1.1 WebSocket Upgrade to Convex sync still succeeds on the exact same port
    const upgStatus = await new Promise<number>((resolve, reject) => {
      const req = https.request({
        hostname: '127.0.0.1',
        port: gateway.port,
        path: '/api/1.33.1/sync',
        ca: state.caCertPem,
        headers: { Connection: 'Upgrade', Upgrade: 'websocket' },
      });
      req.on('upgrade', (res, socket) => {
        socket.destroy();
        resolve(res.statusCode ?? 0);
      });
      req.on('error', reject);
      req.end();
    });
    assert.equal(upgStatus, 101);
    assert.equal(sawWsUpgrade, true);
  } finally {
    h2Client.close();
    await gateway.close();
    await new Promise<void>((r) => mockConvexRpc.close(() => r()));
    engine.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

function buildTestZip(entryName: string, content: Buffer, method: 0 | 8): Buffer {
  const nameBuf = Buffer.from(entryName, 'utf8');
  const payload = method === 8 ? zlib.deflateRawSync(content) : content;

  const lfh = Buffer.alloc(30);
  lfh.writeUInt32LE(0x04034b50, 0);
  lfh.writeUInt16LE(20, 4);
  lfh.writeUInt16LE(0, 6);
  lfh.writeUInt16LE(method, 8);
  lfh.writeUInt32LE(payload.length, 18);
  lfh.writeUInt32LE(content.length, 22);
  lfh.writeUInt16LE(nameBuf.length, 26);
  lfh.writeUInt16LE(0, 28);

  const cdOffset = lfh.length + nameBuf.length + payload.length;
  const cd = Buffer.alloc(46);
  cd.writeUInt32LE(0x02014b50, 0);
  cd.writeUInt16LE(20, 4);
  cd.writeUInt16LE(20, 6);
  cd.writeUInt16LE(0, 8);
  cd.writeUInt16LE(method, 10);
  cd.writeUInt32LE(payload.length, 20);
  cd.writeUInt32LE(content.length, 24);
  cd.writeUInt16LE(nameBuf.length, 28);
  cd.writeUInt32LE(0, 42);

  const cdFull = Buffer.concat([cd, nameBuf]);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cdFull.length, 12);
  eocd.writeUInt32LE(cdOffset, 16);

  return Buffer.concat([lfh, nameBuf, payload, cdFull, eocd]);
}

test('pure-Node ZIP extractor and Range-resumed ensureConvexBackendBinary download & extract cleanly', async () => {
  const payload = Buffer.from('#!/bin/sh\necho lodynest-convex-stub\n'.repeat(200), 'utf8');
  const binName = process.platform === 'win32' ? 'convex-local-backend.exe' : 'convex-local-backend';
  const storedZip = buildTestZip(binName, payload, 0);
  const deflatedZip = buildTestZip(`nested/${binName}`, payload, 8);

  assert.deepEqual(
    extractFileFromZipBuffer(storedZip, (n) => path.basename(n) === binName).data,
    payload
  );
  assert.deepEqual(
    extractFileFromZipBuffer(deflatedZip, (n) => path.basename(n) === binName).data,
    payload
  );

  // Simulate flaky server that aborts half-way on attempt 1 and resumes via HTTP 206 on attempt 2
  let attempts = 0;
  const half = Math.floor(deflatedZip.length / 2);
  const srv = http.createServer((req, res) => {
    attempts += 1;
    const range = req.headers.range;
    if (attempts === 1) {
      res.writeHead(200, { 'Content-Length': String(deflatedZip.length) });
      res.write(deflatedZip.subarray(0, half));
      res.destroy();
      return;
    }
    if (range && range.startsWith('bytes=')) {
      const start = Number(range.slice(6).split('-')[0]);
      const slice = deflatedZip.subarray(start);
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${deflatedZip.length - 1}/${deflatedZip.length}`,
        'Content-Length': String(slice.length),
      });
      res.end(slice);
      return;
    }
    res.writeHead(200, { 'Content-Length': String(deflatedZip.length) });
    res.end(deflatedZip);
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  const srvPort = (srv.address() as { port: number }).port;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lodynest-dl-'));
  const prevEnv = process.env.LODYNEST_CONVEX_BINARY;
  delete process.env.LODYNEST_CONVEX_BINARY;
  try {
    const paths = getServerPaths(tmpDir);
    let lastPercent: number | null = null;
    const binPath = await ensureConvexBackendBinary({
      paths,
      downloadUrlOverride: `http://127.0.0.1:${srvPort}/convex-local-backend.zip`,
      onProgress: (p) => {
        lastPercent = p.percent;
      },
    });
    assert.ok(fs.existsSync(binPath));
    assert.deepEqual(fs.readFileSync(binPath), payload);
    assert.equal(attempts, 2);
    assert.equal(lastPercent, 100);
  } finally {
    if (prevEnv !== undefined) process.env.LODYNEST_CONVEX_BINARY = prevEnv;
    await new Promise<void>((r) => srv.close(() => r()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('LodyNestHostController auto-initializes without --public-ip, starts HTTPS gateway, creates invites, refreshes network, and tears down cleanly', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lodynest-host-ctrl-'));
  const prevEnv = process.env.LODYNEST_CONVEX_BINARY;
  delete process.env.LODYNEST_CONVEX_BINARY;

  const discovered = discoverLocalNetworkEndpoints({
    port: 8443,
    tailscaleProbeOverride: {
      available: true,
      running: true,
      ipv4: '100.88.77.66',
      magicDnsName: 'mac-mini.tail123.ts.net',
    },
  });
  assert.ok(discovered.sanIps.includes('127.0.0.1'));
  assert.ok(discovered.sanIps.includes('100.88.77.66'));
  assert.ok(discovered.trustedOrigins.includes('https://127.0.0.1:8443'));
  assert.ok(discovered.trustedOrigins.includes('https://100.88.77.66:8443'));
  assert.ok(discovered.trustedOrigins.includes('https://mac-mini.tail123.ts.net:8443'));

  const controller = new LodyNestHostController({ dataDir: tmpDir });
  try {
    const freePort = await new Promise<number>((resolve, reject) => {
      const s = http.createServer();
      s.once('error', reject);
      s.listen(0, '127.0.0.1', () => {
        const port = (s.address() as { port: number }).port;
        s.close(() => resolve(port));
      });
    });

    const snap = await controller.start({
      dataDir: tmpDir,
      port: freePort,
      name: 'Test Desktop Hub',
      autoDownloadConvex: false,
      withLocalAgent: false,
    });
    assert.equal(snap.status, 'running');
    assert.equal(snap.initialized, true);
    assert.equal(snap.port, freePort);
    assert.ok(snap.localOrigin?.startsWith('https://127.0.0.1:'));
    assert.ok(snap.caCertPath && fs.existsSync(snap.caCertPath));
    assert.ok(snap.adminEmail);
    assert.ok(snap.initialAdminPassword);
    assert.ok(snap.invites.length >= 1);

    // Verify live HTTPS gateway trusts pinned Root CA over loopback
    const caPem = fs.readFileSync(snap.caCertPath, 'utf8');
    const health = await httpsRequest({
      url: `${snap.localOrigin}/healthz`,
      ca: caPem,
    });
    assert.equal(health.status, 200);
    const healthJson = JSON.parse(health.body) as { status: string; name: string };
    assert.equal(healthJson.status, 'ok');
    assert.equal(healthJson.name, 'Test Desktop Hub');

    // Creating invite & refreshing network succeed live
    const inv = await controller.createServerInvite({ maxUses: 3, ttlHours: 12 });
    assert.ok(inv.code.startsWith('ln_inv_'));
    const refreshed = await controller.refreshNetwork();
    assert.ok(refreshed.invites.some((i) => i.code === inv.code));

    await controller.stop();
    assert.equal(controller.getSnapshot().status, 'stopped');
  } finally {
    await controller.stop();
    if (prevEnv !== undefined) process.env.LODYNEST_CONVEX_BINARY = prevEnv;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
