import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createBlobEdgeHandler } from '../../blob-edge/src/index.ts';
import { verifyAndExtractPinnedCa } from '../../pki/src/index.ts';
import {
  createStreamsHttpHandler,
  encodeStreamOffset,
  signEdDsaJwt,
  SqliteDurableStreamsEngine,
} from '../../streams-gateway/src/index.ts';
import {
  classifyRoute,
  disambiguateConvexPostTarget,
  initServerState,
  loadServerState,
  requiresBodyDisambiguation,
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
