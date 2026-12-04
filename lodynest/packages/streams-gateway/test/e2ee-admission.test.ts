import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createBlobEdgeHandler } from '../../blob-edge/src/index.ts';
import {
  createE2eeStreamAdmissionHook,
  createStreamsHttpHandler,
  encodeStreamOffset,
  openE2eeUpdateBatch,
  sealE2eeSnapshot,
  sealE2eeUpdateBatch,
  signEdDsaJwt,
  SqliteDurableStreamsEngine,
} from '../src/index.ts';

function generateEd25519KeyPairRaw() {
  const kp = crypto.generateKeyPairSync('ed25519');
  const spkiDer = kp.publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
  // Raw 32-byte Ed25519 public key is the last 32 bytes of SPKI DER
  const raw32 = spkiDer.subarray(spkiDer.length - 32);
  return {
    privateKey: kp.privateKey,
    publicKey: kp.publicKey,
    raw32,
    hex: raw32.toString('hex'),
  };
}

function walkFiles(dir: string): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) results.push(...walkFiles(full));
    else results.push(full);
  }
  return results;
}

test('E2EE Streams admission rejects plaintext/forged frames and guarantees 0 canary plaintext bytes on disk', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lodynest-e2ee-canary-'));
  const dbPath = path.join(tmpDir, 'streams.sqlite');
  const blobsDir = path.join(tmpDir, 'blobs');

  // JWT signing keypair (server control plane)
  const jwtKeys = crypto.generateKeyPairSync('ed25519', {
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });

  // Two E2EE devices sharing an epoch symmetric key (server NEVER sees symmetricKey32)
  const deviceA = generateEd25519KeyPairRaw();
  const deviceB = generateEd25519KeyPairRaw();
  const symmetricKey32 = crypto.randomBytes(32);

  const workspaceId = 'ws_e2ee_canary';
  const genesisHash = crypto.createHash('sha256').update('lody-e2ee-test-genesis-v1').digest('hex');
  const resource = 'session:sess_01';
  const streamId = `${workspaceId}:${resource}`;

  const engine = new SqliteDurableStreamsEngine(dbPath);
  const streamsHandler = createStreamsHttpHandler({
    engine,
    jwtPublicKeyPem: jwtKeys.publicKey,
    admissionHook: createE2eeStreamAdmissionHook(engine),
  });
  const blobHandler = createBlobEdgeHandler({
    blobsDir,
    jwtPublicKeyPem: jwtKeys.publicKey,
  });

  const server = http.createServer((req, res) => {
    if ((req.url ?? '').startsWith('/ds/')) {
      void streamsHandler(req, res);
    } else {
      void blobHandler(req, res);
    }
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const tokenA = signEdDsaJwt(
      {
        kind: 'streams',
        sub: 'user_alice',
        workspaceId,
        scope: 'e2ee',
        genesisHash,
        deviceKeyHex: deviceA.hex,
        bucketId: 'e2ee',
      },
      jwtKeys.privateKey,
      { expiresInSeconds: 300 }
    ).token;

    const attachmentTokenA = signEdDsaJwt(
      {
        kind: 'attachment',
        sub: 'user_alice',
        workspaceId,
        scope: 'e2ee',
        genesisHash,
        deviceKeyHex: deviceA.hex,
      },
      jwtKeys.privateKey,
      { expiresInSeconds: 300 }
    ).token;

    const streamUrl = `${baseUrl}/ds/e2ee/${encodeURIComponent(streamId)}`;

    // 1. Plaintext write MUST be strictly rejected with 400
    const plaintextRes = await fetch(streamUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tokenA}`,
        'Content-Type': 'application/octet-stream',
      },
      body: Buffer.from('UNENCRYPTED_PLAINTEXT_MUST_BE_REJECTED', 'utf8'),
    });
    assert.equal(plaintextRes.status, 400);
    const plaintextErr = (await plaintextRes.json()) as { error: string };
    assert.equal(plaintextErr.error, 'e2ee_update_rejected');

    // 2. Validly sealed & signed E2EE update batch with CANARY secret succeeds
    const CANARY = 'CANARY_SECRET_PLAINTEXT_9F42B7C1_DO_NOT_LEAK';
    const sealedBatch = sealE2eeUpdateBatch({
      genesisHash,
      resource,
      epoch: 1,
      symmetricKey32,
      devicePrivateKey: deviceA.privateKey,
      devicePublicKeyRaw32: deviceA.raw32,
      plaintext: Buffer.from(`{"msg":"${CANARY}","step":1}`, 'utf8'),
    });

    const okRes = await fetch(streamUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tokenA}`,
        'Content-Type': 'application/octet-stream',
      },
      body: new Uint8Array(sealedBatch),
    });
    assert.equal(okRes.status, 204);
    const nextOffsetHeader = okRes.headers.get('stream-next-offset');
    assert.ok(nextOffsetHeader);

    // 3. Tampering 1 bit in ciphertext MUST fail Ed25519 signature verification (400)
    const tampered = Buffer.from(sealedBatch);
    tampered[tampered.length - 80] ^= 0x01;
    const tamperedRes = await fetch(streamUrl, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: new Uint8Array(tampered),
    });
    assert.equal(tamperedRes.status, 400);

    // 4. Signing with device B's key while presenting device A's JWT MUST fail (400)
    const wrongDeviceBatch = sealE2eeUpdateBatch({
      genesisHash,
      resource,
      epoch: 1,
      symmetricKey32,
      devicePrivateKey: deviceB.privateKey,
      devicePublicKeyRaw32: deviceB.raw32,
      plaintext: Buffer.from('wrong-signer', 'utf8'),
    });
    const wrongSignerRes = await fetch(streamUrl, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: new Uint8Array(wrongDeviceBatch),
    });
    assert.equal(wrongSignerRes.status, 400);

    // 5. Device B reads back the stream & decrypts exact canary plaintext locally
    const tokenB = signEdDsaJwt(
      {
        kind: 'streams',
        sub: 'user_bob',
        workspaceId,
        scope: 'e2ee',
        genesisHash,
        deviceKeyHex: deviceB.hex,
        bucketId: 'e2ee',
      },
      jwtKeys.privateKey,
      { expiresInSeconds: 300 }
    ).token;

    const readRes = await fetch(`${streamUrl}?offset=0`, {
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    assert.equal(readRes.status, 200);
    const wireBytes = Buffer.from(await readRes.arrayBuffer());
    const decrypted = openE2eeUpdateBatch({ batch: wireBytes, symmetricKey32 });
    assert.equal(decrypted.length, 1);
    assert.equal(decrypted[0]!.toString('utf8'), `{"msg":"${CANARY}","step":1}`);

    // 6. E2EE Snapshot at non-boundary offset MUST fail, while exact boundary offset succeeds
    const validSnapOffset = Number(nextOffsetHeader);
    const badSnap = sealE2eeSnapshot({
      genesisHash,
      resource,
      epoch: 1,
      continuationOffset: encodeStreamOffset(validSnapOffset - 1),
      symmetricKey32,
      devicePrivateKey: deviceA.privateKey,
      devicePublicKeyRaw32: deviceA.raw32,
      plaintext: Buffer.from(`snap:${CANARY}`, 'utf8'),
    });
    const badSnapRes = await fetch(
      `${streamUrl}/snapshot/${encodeStreamOffset(validSnapOffset - 1)}`,
      {
        method: 'PUT',
        headers: { Authorization: `Bearer ${tokenA}` },
        body: new Uint8Array(badSnap),
      }
    );
    assert.equal(badSnapRes.status, 400);

    const goodSnap = sealE2eeSnapshot({
      genesisHash,
      resource,
      epoch: 1,
      continuationOffset: encodeStreamOffset(validSnapOffset),
      symmetricKey32,
      devicePrivateKey: deviceA.privateKey,
      devicePublicKeyRaw32: deviceA.raw32,
      plaintext: Buffer.from(`snap:${CANARY}`, 'utf8'),
    });
    const goodSnapRes = await fetch(
      `${streamUrl}/snapshot/${encodeStreamOffset(validSnapOffset)}`,
      {
        method: 'PUT',
        headers: { Authorization: `Bearer ${tokenA}` },
        body: new Uint8Array(goodSnap),
      }
    );
    assert.equal(goodSnapRes.status, 204);

    // 7. Encrypted E2EE attachment upload containing encrypted CANARY
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('chacha20-poly1305', symmetricKey32, iv, {
      authTagLength: 16,
    });
    const encBlob = Buffer.concat([
      iv,
      cipher.update(Buffer.from(`attachment:${CANARY}`, 'utf8')),
      cipher.final(),
      cipher.getAuthTag(),
    ]);
    const blobSha = crypto.createHash('sha256').update(encBlob).digest('hex');
    const blobRes = await fetch(
      `${baseUrl}/api/workspaces/${workspaceId}/session-encrypted-files/upload`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${attachmentTokenA}`,
          'x-session-id': 'sess_01',
          'x-file-name': 'secret.bin',
          'x-mime-type': 'application/octet-stream',
          'x-sha256': blobSha,
        },
        body: new Uint8Array(encBlob),
      }
    );
    assert.equal(blobRes.status, 200);

    // 8. CANARY PLAINTEXT-LEAK SCAN across EVERY file on disk (SQLite main + WAL + blobs)
    const allFiles = walkFiles(tmpDir);
    assert.ok(allFiles.length >= 2, 'Expected persisted SQLite & blob files on disk');
    const canaryBuf = Buffer.from(CANARY, 'utf8');
    for (const file of allFiles) {
      const raw = fs.readFileSync(file);
      assert.equal(
        raw.includes(canaryBuf),
        false,
        `CRITICAL: Plaintext canary leaked into persisted server file: ${file}`
      );
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    engine.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
