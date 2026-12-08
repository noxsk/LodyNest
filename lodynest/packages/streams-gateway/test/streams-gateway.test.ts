import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import test from 'node:test';
import {
  admitE2eeSnapshotBuffer,
  admitE2eeUpdateBatchBuffer,
  createStreamsHttpHandler,
  encodeStreamOffset,
  extractLoroEphemeralKey,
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

function makeLoroSingleEntryEphemeralPayload(key: string, valueBytes: Buffer): Buffer {
  const keyBuf = Buffer.from(key, 'utf8');
  return Buffer.concat([Buffer.from([1, keyBuf.length]), keyBuf, valueBytes]);
}

function readSseUntil(
  port: number,
  reqPath: string,
  headers: Record<string, string>,
  stopWhen: (raw: string) => boolean
): Promise<{ status: number; headers: http.IncomingHttpHeaders; raw: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path: reqPath, method: 'GET', headers }, (res) => {
      let raw = '';
      const timer = setTimeout(() => {
        req.destroy();
        reject(new Error(`SSE timeout. Collected so far: ${JSON.stringify(raw)}`));
      }, 4_000);
      res.on('data', (chunk: Buffer) => {
        raw += chunk.toString('utf8');
        if (stopWhen(raw)) {
          clearTimeout(timer);
          req.destroy();
          resolve({ status: res.statusCode ?? 0, headers: res.headers, raw });
        }
      });
      res.on('error', () => {
        // Ignore expected destroy-induced error after resolve
      });
    });
    req.on('error', (err) => {
      if ((err as NodeJS.ErrnoException).code !== 'ECONNRESET') reject(err);
    });
    req.end();
  });
}

test('Durable Streams wire protocol supports multipart /bootstrap, CAS mismatch headers, offset=now, base64 SSE, and multi-device ephemeral bootstrap', async () => {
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

  const token = signEdDsaJwt(
    { kind: 'streams', sub: 'u1', workspaceId: 'ws_proto', scope: 'ordinary' },
    privPem,
    { expiresInSeconds: 600 }
  ).token;
  const authHeaders = { Authorization: `Bearer ${token}` };
  const streamPath = '/ds/lody/ws_proto%3Ameta';

  try {
    // 1. Multi-entry stream -> GET /bootstrap returns multipart/mixed with Stream-Snapshot-Offset: -1
    await request(port, { method: 'PUT', path: streamPath, headers: authHeaders });
    await request(port, {
      method: 'POST',
      path: streamPath,
      headers: { ...authHeaders, 'Content-Type': 'application/octet-stream' },
      body: Buffer.from('chunk-1'),
    });
    await request(port, {
      method: 'POST',
      path: streamPath,
      headers: { ...authHeaders, 'Content-Type': 'application/octet-stream' },
      body: Buffer.from('chunk-2'),
    });

    const headRes = await request(port, { method: 'HEAD', path: streamPath, headers: authHeaders });
    assert.equal(headRes.status, 200);
    assert.equal(headRes.headers['stream-extensions'], 'append-cas');

    const casConflict = await request(port, {
      method: 'POST',
      path: `${streamPath}/append-cas?offset=${encodeStreamOffset(0)}`,
      headers: authHeaders,
      body: Buffer.from('stale'),
    });
    assert.equal(casConflict.status, 409);
    assert.equal(casConflict.headers['stream-cas-mismatch'], 'true');
    assert.equal(casConflict.headers['stream-expected-offset'], encodeStreamOffset(0));
    assert.equal(casConflict.headers['stream-next-offset'], encodeStreamOffset(14));

    const bootNoSnap = await request(port, {
      path: `${streamPath}/bootstrap`,
      headers: authHeaders,
    });
    assert.equal(bootNoSnap.status, 200);
    assert.match(String(bootNoSnap.headers['content-type']), /^multipart\/mixed; boundary="/);
    assert.equal(bootNoSnap.headers['stream-snapshot-offset'], '-1');
    assert.equal(bootNoSnap.headers['stream-next-offset'], encodeStreamOffset(14));
    assert.equal(bootNoSnap.headers['stream-up-to-date'], 'true');
    assert.equal(bootNoSnap.headers['stream-closed'], 'false');
    assert.equal(bootNoSnap.headers['stream-cursor'], encodeStreamOffset(14));
    const bootText = bootNoSnap.body.toString('utf8');
    assert.ok(bootText.includes('chunk-1'));
    assert.ok(bootText.includes('chunk-2'));

    // Multi-entry GET from offset 0 also preserves discrete boundaries via multipart/mixed
    const multiGet = await request(port, {
      path: `${streamPath}?offset=0`,
      headers: authHeaders,
    });
    assert.equal(multiGet.status, 200);
    assert.match(String(multiGet.headers['content-type']), /^multipart\/mixed; boundary="/);

    // 2. offset=now&live=long-poll emits Stream-Content-Offset and wakes on next append
    const nowPoll = request(port, {
      path: `${streamPath}?offset=now&live=long-poll&timeout=4000`,
      headers: authHeaders,
    });
    await new Promise((r) => setTimeout(r, 30));
    await request(port, {
      method: 'POST',
      path: streamPath,
      headers: authHeaders,
      body: Buffer.from('chunk-3'),
    });
    const wokeNow = await nowPoll;
    assert.equal(wokeNow.status, 200);
    assert.equal(wokeNow.headers['stream-content-offset'], encodeStreamOffset(14));
    assert.equal(wokeNow.headers['stream-next-offset'], encodeStreamOffset(21));
    assert.equal(wokeNow.body.toString('utf8'), 'chunk-3');

    // 3. Durable SSE sets Stream-SSE-Data-Encoding: base64 and delivers live base64 frames + control
    const ssePromise = readSseUntil(
      port,
      `${streamPath}?offset=now&live=sse`,
      authHeaders,
      (raw) => raw.includes(Buffer.from('live-frame').toString('base64'))
    );
    await new Promise((r) => setTimeout(r, 30));
    await request(port, {
      method: 'POST',
      path: streamPath,
      headers: authHeaders,
      body: Buffer.from('live-frame'),
    });
    const sseRes = await ssePromise;
    assert.equal(sseRes.status, 200);
    assert.equal(sseRes.headers['stream-sse-data-encoding'], 'base64');
    assert.ok(sseRes.raw.includes('event: control\n'));
    assert.ok(sseRes.raw.includes('"streamCursor"'));
    assert.ok(sseRes.raw.includes(`event: data\ndata: ${Buffer.from('live-frame').toString('base64')}\n\n`));

    // 4. Ephemeral presence SSE: empty channel immediately emits `event: bootstrap`
    const emptyPresence = await readSseUntil(
      port,
      `${streamPath}?ephemeral=presence&live=sse`,
      authHeaders,
      (raw) => raw.includes('event: bootstrap\ndata: \n\n')
    );
    assert.equal(emptyPresence.status, 200);
    assert.equal(emptyPresence.headers['stream-sse-data-encoding'], 'base64');

    // 5. Multi-device Loro ephemeral isolation: Device A and Device B preserve independent presence slots
    const devAFrame = makeLoroSingleEntryEphemeralPayload('machine:dev-a', Buffer.from([0xaa, 0x01]));
    const devBFrame = makeLoroSingleEntryEphemeralPayload('machine:dev-b', Buffer.from([0xbb, 0x02]));
    assert.equal(extractLoroEphemeralKey(devAFrame), 'machine:dev-a');
    assert.equal(extractLoroEphemeralKey(devBFrame), 'machine:dev-b');

    await request(port, {
      method: 'POST',
      path: `${streamPath}?ephemeral=presence`,
      headers: authHeaders,
      body: devAFrame,
    });
    await request(port, {
      method: 'POST',
      path: `${streamPath}?awareness=presence`,
      headers: authHeaders,
      body: devBFrame,
    });

    const bothPeersSse = await readSseUntil(
      port,
      `${streamPath}?ephemeral=presence&live=sse`,
      authHeaders,
      (raw) =>
        raw.includes(`event: bootstrap\ndata: ${devAFrame.toString('base64')}\n\n`) &&
        raw.includes(`event: data\ndata: ${devBFrame.toString('base64')}\n\n`)
    );
    assert.equal(bothPeersSse.status, 200);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    engine.close();
  }
});

test('E2EE streams admission supports Content v1 frames (upstream #3860) and rejects forged/mismatched v1 frames', () => {
  const genesisHash = '11'.repeat(32);
  const signerDeviceId = crypto.randomBytes(32);
  const signerDeviceHex = signerDeviceId.toString('hex');
  const otherDeviceHex = '22'.repeat(32);

  // Build valid LSCE v2 + Content v1 update batch (39 prefix + 24 nonce + 8 ct + 16 tag + 96 P-384 sig)
  const lsceUpdateHeader = Buffer.from([76, 83, 67, 69, 2, 1, 0, 1, 0, 0, 3]);
  const v1Prefix = Buffer.alloc(39);
  v1Prefix[0] = 1; // Content v1
  v1Prefix.writeUInt32BE(3, 1); // epoch = 3
  v1Prefix.writeUInt16BE(0, 5); // docEpoch = 0
  signerDeviceId.copy(v1Prefix, 7);
  const v1Body = Buffer.concat([
    v1Prefix,
    crypto.randomBytes(24), // nonce
    crypto.randomBytes(8), // ciphertext
    crypto.randomBytes(16), // AEAD tag
    crypto.randomBytes(96), // P-384 signature
  ]);
  const updateItem = Buffer.concat([lsceUpdateHeader, v1Body]);
  const updateBatch = Buffer.alloc(4 + updateItem.length);
  updateBatch.writeUInt32BE(updateItem.length, 0);
  updateItem.copy(updateBatch, 4);

  const admitted = admitE2eeUpdateBatchBuffer({
    genesisHash,
    resource: 'doc:abc',
    streamId: 'ws1:doc:abc',
    body: updateBatch,
    expectedDeviceHex: signerDeviceHex,
  });
  assert.deepEqual(admitted, { frameCount: 1, epochs: [3] });

  // Mismatched signerDeviceId rejected
  assert.throws(
    () =>
      admitE2eeUpdateBatchBuffer({
        genesisHash,
        resource: 'doc:abc',
        streamId: 'ws1:doc:abc',
        body: updateBatch,
        expectedDeviceHex: otherDeviceHex,
      }),
    /signer device/
  );

  // All-zero P-384 signature rejected
  const zeroSigBatch = Buffer.from(updateBatch);
  zeroSigBatch.fill(0, zeroSigBatch.length - 96);
  assert.throws(
    () =>
      admitE2eeUpdateBatchBuffer({
        genesisHash,
        resource: 'doc:abc',
        streamId: 'ws1:doc:abc',
        body: zeroSigBatch,
        expectedDeviceHex: signerDeviceHex,
      }),
    /P-384 content v1 signature/
  );

  // Valid LSCE v2 + Content v1 snapshot frame with exact continuationOffset
  const offsetStr = encodeStreamOffset(42);
  const offsetBuf = Buffer.from(offsetStr, 'ascii');
  const snapPrefix = Buffer.alloc(39 + 2 + offsetBuf.length);
  v1Prefix.copy(snapPrefix, 0);
  snapPrefix.writeUInt16BE(offsetBuf.length, 39);
  offsetBuf.copy(snapPrefix, 41);
  const lsceSnapHeader = Buffer.from([76, 83, 67, 69, 2, 2, 0, 1, 0, 0, 4]);
  const snapBody = Buffer.concat([
    lsceSnapHeader,
    snapPrefix,
    crypto.randomBytes(24),
    crypto.randomBytes(16),
    crypto.randomBytes(16),
    crypto.randomBytes(96),
  ]);
  const snapRes = admitE2eeSnapshotBuffer({
    genesisHash,
    resource: 'doc:abc',
    streamId: 'ws1:doc:abc',
    continuationOffset: offsetStr,
    body: snapBody,
    expectedDeviceHex: signerDeviceHex,
  });
  assert.deepEqual(snapRes, { epoch: 3, deviceHex: signerDeviceHex });

  // Wrong continuationOffset rejected
  assert.throws(
    () =>
      admitE2eeSnapshotBuffer({
        genesisHash,
        resource: 'doc:abc',
        streamId: 'ws1:doc:abc',
        continuationOffset: encodeStreamOffset(99),
        body: snapBody,
        expectedDeviceHex: signerDeviceHex,
      }),
    /invalid-snapshot-offset/
  );

  // Encrypted Roost session history stream (`{ws}:sh:{sessionId}`) admits updates and rejects snapshots fail-closed (#3872)
  const roostAdmitted = admitE2eeUpdateBatchBuffer({
    genesisHash,
    resource: 'sh:sess_01',
    streamId: 'ws1:sh:sess_01',
    body: updateBatch,
    expectedDeviceHex: signerDeviceHex,
  });
  assert.deepEqual(roostAdmitted, { frameCount: 1, epochs: [3] });

  assert.throws(
    () =>
      admitE2eeSnapshotBuffer({
        genesisHash,
        resource: 'sh:sess_01',
        streamId: 'ws1:sh:sess_01',
        continuationOffset: offsetStr,
        body: snapBody,
        expectedDeviceHex: signerDeviceHex,
      }),
    /roost streams do not accept snapshots/
  );
});
