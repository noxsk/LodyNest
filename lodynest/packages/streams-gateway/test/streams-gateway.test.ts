import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import test from 'node:test';
import {
  createStreamsHttpHandler,
  encodeStreamOffset,
  JwtVerificationError,
  signEdDsaJwt,
  SqliteDurableStreamsEngine,
  verifyEdDsaJwt,
} from '../src/index.ts';

function request(
  port: number,
  options: {
    method?: string;
    path: string;
    headers?: Record<string, string>;
    body?: Buffer | string;
  }
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: options.path,
        method: options.method ?? 'GET',
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          })
        );
      }
    );
    req.on('error', reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

test('Ed25519 JWT signing, verification, expiry, and kind enforcement', () => {
  const pair = crypto.generateKeyPairSync('ed25519');
  const privPem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const pubPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();

  const { token, expiresIn } = signEdDsaJwt(
    { kind: 'streams', sub: 'user_1', workspaceId: 'ws_alpha', scope: 'ordinary' },
    privPem,
    { expiresInSeconds: 300, nowMs: 1_700_000_000_000 }
  );
  assert.equal(expiresIn, 300);

  const verified = verifyEdDsaJwt(token, pubPem, {
    expectedKind: 'streams',
    nowMs: 1_700_000_100_000,
  });
  assert.equal(verified.sub, 'user_1');
  assert.equal(verified.workspaceId, 'ws_alpha');

  // Wrong kind rejected
  assert.throws(
    () => verifyEdDsaJwt(token, pubPem, { expectedKind: 'attachment', nowMs: 1_700_000_100_000 }),
    (err: unknown) => err instanceof JwtVerificationError && err.code === 'invalid_claims'
  );

  // Expired rejected
  assert.throws(
    () => verifyEdDsaJwt(token, pubPem, { expectedKind: 'streams', nowMs: 1_700_001_000_000 }),
    (err: unknown) => err instanceof JwtVerificationError && err.code === 'expired'
  );

  // Tampered payload rejected
  const [h, p, s] = token.split('.');
  const tampered = `${h}.${p!.slice(0, -2)}AA.${s}`;
  assert.throws(
    () => verifyEdDsaJwt(tampered, pubPem, { nowMs: 1_700_000_100_000 }),
    (err: unknown) => err instanceof JwtVerificationError && err.code === 'invalid_signature'
  );
});

test('Durable Streams HTTP gateway enforces workspace prefix, rpcOnly, CAS, snapshots, record-boundary, long-poll, and presence', async () => {
  const pair = crypto.generateKeyPairSync('ed25519');
  const privPem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const pubPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();

  const engine = new SqliteDurableStreamsEngine(':memory:');
  const handler = createStreamsHttpHandler({
    engine,
    jwtPublicKeyPem: pubPem,
    defaultLongPollTimeoutMs: 5_000,
  });
  const server = http.createServer((req, res) => {
    void handler(req, res);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as { port: number }).port;

  const wsToken = signEdDsaJwt(
    { kind: 'streams', sub: 'u1', workspaceId: 'ws1', scope: 'ordinary' },
    privPem,
    { expiresInSeconds: 600 }
  ).token;

  const rpcOnlyToken = signEdDsaJwt(
    { kind: 'streams', sub: 'm1', workspaceId: 'ws1', scope: 'e2ee', rpcOnly: true },
    privPem,
    { expiresInSeconds: 600 }
  ).token;

  const authHeaders = { Authorization: `Bearer ${wsToken}` };

  try {
    // 1. Missing token -> 401
    const unauth = await request(port, { path: '/ds/lody/ws1%3Ameta' });
    assert.equal(unauth.status, 401);

    // 2. Cross-workspace access -> 403
    const crossWs = await request(port, {
      path: '/ds/lody/ws2%3Ameta',
      headers: authHeaders,
    });
    assert.equal(crossWs.status, 403);

    // 3. rpcOnly token blocked on non-RPC stream, allowed on :e2ee-rpc:
    const blockedDoc = await request(port, {
      method: 'PUT',
      path: '/ds/lody/ws1%3As%3Asess1',
      headers: { Authorization: `Bearer ${rpcOnlyToken}` },
    });
    assert.equal(blockedDoc.status, 403);

    const allowedRpc = await request(port, {
      method: 'PUT',
      path: '/ds/lody/ws1%3Ae2ee-rpc%3Areq%3Am1',
      headers: { Authorization: `Bearer ${rpcOnlyToken}` },
    });
    assert.equal(allowedRpc.status, 201);

    // 4. Stream create + append + CAS + conflict
    const streamPath = '/ds/lody/ws1%3As%3Asess1';
    const created = await request(port, { method: 'PUT', path: streamPath, headers: authHeaders });
    assert.equal(created.status, 201);
    assert.equal(created.headers['stream-next-offset'], encodeStreamOffset(0));

    const ap1 = await request(port, {
      method: 'POST',
      path: `${streamPath}/append-cas?offset=${encodeStreamOffset(0)}`,
      headers: authHeaders,
      body: Buffer.from('hello'),
    });
    assert.equal(ap1.status, 204);
    assert.equal(ap1.headers['stream-next-offset'], encodeStreamOffset(5));

    // Stale CAS offset -> 409 Conflict with actual head
    const conflict = await request(port, {
      method: 'POST',
      path: `${streamPath}/append-cas?offset=${encodeStreamOffset(0)}`,
      headers: authHeaders,
      body: Buffer.from('stale'),
    });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.headers['stream-next-offset'], encodeStreamOffset(5));

    // Second append -> head = 11
    const ap2 = await request(port, {
      method: 'POST',
      path: streamPath,
      headers: authHeaders,
      body: Buffer.from('-world'),
    });
    assert.equal(ap2.status, 204);
    assert.equal(ap2.headers['stream-next-offset'], encodeStreamOffset(11));

    // 5. Record boundary check (matches patched sqlite-riverrun)
    const rbValid = await request(port, {
      path: `${streamPath}/record-boundary?offset=${encodeStreamOffset(5)}`,
      headers: authHeaders,
    });
    assert.equal(rbValid.status, 200);
    assert.deepEqual(JSON.parse(rbValid.body.toString()), {
      offset: encodeStreamOffset(5),
      boundary: true,
      notAfterHead: true,
      head: encodeStreamOffset(11),
    });

    const rbMid = await request(port, {
      path: `${streamPath}/record-boundary?offset=${encodeStreamOffset(3)}`,
      headers: authHeaders,
    });
    assert.equal(JSON.parse(rbMid.body.toString()).boundary, false);

    // 6. Snapshot PUT at valid boundary + 307 redirect + readback + HEAD header
    const snapPut = await request(port, {
      method: 'PUT',
      path: `${streamPath}/snapshot/${encodeStreamOffset(5)}`,
      headers: authHeaders,
      body: Buffer.from('SNAP5'),
    });
    assert.equal(snapPut.status, 204);

    const snapRedir = await request(port, {
      path: `${streamPath}/snapshot`,
      headers: authHeaders,
    });
    assert.equal(snapRedir.status, 307);
    assert.equal(snapRedir.headers['stream-snapshot-offset'], encodeStreamOffset(5));

    const head = await request(port, { method: 'HEAD', path: streamPath, headers: authHeaders });
    assert.equal(head.status, 200);
    assert.equal(head.headers['stream-next-offset'], encodeStreamOffset(11));
    assert.equal(head.headers['stream-snapshot-offset'], encodeStreamOffset(5));

    // 7. Long-poll wakeup on concurrent append
    const longPollPromise = request(port, {
      path: `${streamPath}?offset=${encodeStreamOffset(11)}&live=long-poll&timeout=5000`,
      headers: authHeaders,
    });
    await new Promise((r) => setTimeout(r, 25));
    await request(port, {
      method: 'POST',
      path: streamPath,
      headers: authHeaders,
      body: Buffer.from('!'),
    });
    const woke = await longPollPromise;
    assert.equal(woke.status, 200);
    assert.equal(woke.body.toString('utf8'), '!');
    assert.equal(woke.headers['stream-next-offset'], encodeStreamOffset(12));

    // 8. Ephemeral presence channel
    const presPut = await request(port, {
      method: 'POST',
      path: '/ds/lody/ws1%3Ameta?ephemeral=presence',
      headers: authHeaders,
      body: Buffer.from('presence-bytes'),
    });
    assert.equal(presPut.status, 204);

    const presGet = await request(port, {
      path: '/ds/lody/ws1%3Ameta?ephemeral=presence',
      headers: authHeaders,
    });
    assert.equal(presGet.status, 200);
    assert.equal(presGet.body.toString('utf8'), 'presence-bytes');
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    engine.close();
  }
});
